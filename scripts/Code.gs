const API_URL = "https://rest.budgetbakers.com/wallet/v1/api";
const LOOKBACK_DAYS = 60;
const BANK_LABEL = "Revolut";
const PENDING_ALERT_HOURS = 120;
const MAX_RETRY_WAIT_SECONDS = 30;
const DONE_PREFIX = "done:";
const CUTOVER_PREFIX = "CUTOVER_";
const OWN_ACCOUNTS = "OWN_ACCOUNTS";
const LAST_MAIL = "mail:last";
const DAY_MS = 864e5;

function setup() {
  if (!PropertiesService.getScriptProperties().getProperty("WALLET_TOKEN")) {
    throw new Error(
      "Add the WALLET_TOKEN script property first (Project Settings > Script properties)",
    );
  }
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === "sync")
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger("sync").timeBased().everyHours(1).create();
  sync();
}

function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const report = run_(false);
    console.log(JSON.stringify(report));
    notify_(report);
    if (report.failed.length)
      throw new Error(
        `Wallet rejected some records: ${JSON.stringify(report.failed)}`,
      );
  } finally {
    lock.releaseLock();
  }
}

function preview() {
  const report = run_(true);
  console.log(JSON.stringify(report, null, 2));
  return report;
}

function run_(dryRun) {
  const config = PropertiesService.getScriptProperties().getProperties();
  const props = PropertiesService.getUserProperties();
  const state = props.getProperties();
  const wallet = walletClient_(config.WALLET_TOKEN);
  const now = new Date();
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
  const ownAccounts = ownAccounts_(config);
  const pairs = pairAccounts_(wallet.list("accounts", {}), config);
  const records = (side) =>
    wallet.list("records", {
      accountId: pairs.map((pair) => pair[side].id).join(","),
      recordType: "expense",
      recordDate: `gte.${since.toISOString()}`,
      sortBy: "+recordDate",
    });
  const labelIds = dryRun ? [] : [bankLabelId_(wallet)];
  const plan = plan_({
    pairs,
    bankRecords: records("bank"),
    state,
    ownAccounts,
    labelIds,
    now,
    existing: existingRecords_(records("manual")),
  });
  let failed = [];
  if (!dryRun) {
    if (Object.keys(plan.adopted).length) props.setProperties(plan.adopted);
    failed = execute_(wallet, props, plan.units);
    prune_(props, state, since);
  }
  return report_(plan, now, dryRun, failed);
}

function ownAccounts_(config) {
  if (config[OWN_ACCOUNTS] === undefined)
    throw new Error(
      `Add the ${OWN_ACCOUNTS} script property: your other IBANs, comma-separated`,
    );
  return config[OWN_ACCOUNTS].replace(/\s/g, "").split(",").filter(Boolean);
}

function pairAccounts_(accounts, config) {
  const pairs = accounts
    .filter((account) => !account.isBankSync && !account.archived)
    .map((manual) => ({
      manual,
      bank: accounts.find(
        (account) =>
          account.isBankSync &&
          !account.archived &&
          account.bankAccountNumber &&
          account.bankAccountNumber === manual.bankAccountNumber,
      ),
    }))
    .filter((pair) => pair.bank);
  if (!pairs.length)
    throw new Error("No manual account with a bank-synced twin");
  return pairs.map((pair) => {
    const key = CUTOVER_PREFIX + pair.manual.name;
    const cutover = Date.parse(config[key]);
    if (Number.isNaN(cutover))
      throw new Error(
        `Add the ${key} script property: a date like 2026-11-30T13:51:46Z`,
      );
    return { ...pair, cutover };
  });
}

function plan_({
  pairs,
  bankRecords,
  state,
  ownAccounts,
  labelIds,
  now,
  existing,
}) {
  const byBank = Object.fromEntries(pairs.map((pair) => [pair.bank.id, pair]));
  const keyOf = (record) =>
    sameDayKey_(
      byBank[record.accountId].manual.id,
      record.recordDate,
      record.amount.value,
    );
  const units = [];
  const waiting = [];
  const adopted = {};

  for (const record of bankRecords) {
    const key = keyOf(record);
    if (state[DONE_PREFIX + record.id] && existing[key]) existing[key] -= 1;
  }
  for (const record of bankRecords) {
    const pair = byBank[record.accountId];
    if (
      record.recordState === "void" ||
      Date.parse(record.recordDate) <= pair.cutover ||
      state[DONE_PREFIX + record.id] ||
      isExcluded_(record, ownAccounts)
    )
      continue;
    const value = record.amount.value;
    const keys = { [DONE_PREFIX + record.id]: record.recordDate };
    const summary = {
      date: record.recordDate,
      account: pair.manual.name,
      amount: value,
      note: record.note || record.counterParty || "",
    };
    if (record.recordState === "uncleared") {
      waiting.push({
        ...summary,
        account: pair.bank.name,
        hours: Math.round((now - Date.parse(record.recordDate)) / 36e5),
      });
      continue;
    }
    const key = keyOf(record);
    if (existing[key]) {
      existing[key] -= 1;
      Object.assign(adopted, keys);
      continue;
    }
    const body = {
      accountId: pair.manual.id,
      amount: { value },
      recordDate: record.recordDate,
      labelIds,
      ...(record.note ? { note: record.note } : {}),
      ...(record.counterParty ? { counterParty: record.counterParty } : {}),
      ...(record.category ? { categoryId: record.category.id } : {}),
    };
    units.push({
      keys,
      body,
      summary: {
        ...summary,
        kind: record.category ? record.category.name : "",
      },
    });
  }
  return { units, waiting, adopted };
}

function isExcluded_(record, ownAccounts) {
  return (
    Boolean(record.transfer) ||
    ownAccounts.some((iban) => (record.counterParty || "").includes(iban))
  );
}

function existingRecords_(records) {
  const existing = {};
  for (const record of records) {
    if (record.recordState === "void") continue;
    const key = sameDayKey_(
      record.accountId,
      record.recordDate,
      record.amount.value,
    );
    existing[key] = (existing[key] || 0) + 1;
  }
  return existing;
}

function sameDayKey_(accountId, date, value) {
  return `${accountId}|${day_(date)}|${value}`;
}

function execute_(wallet, props, units) {
  const failures = [];
  for (let start = 0; start < units.length; start += 50) {
    const batch = units.slice(start, start + 50);
    const response = wallet.call(
      "post",
      "records",
      { returnData: "false" },
      batch.map((unit) => unit.body),
    );
    const results = Object.fromEntries(
      response.results.map((result) => [result.inputIndex, result]),
    );
    const done = {};
    batch.forEach((unit, index) => {
      const result = results[index] || {};
      if (result.success) Object.assign(done, unit.keys);
      else
        failures.push({
          unit: unit.summary,
          error: result.error || "no result",
        });
    });
    props.setProperties(done);
  }
  return failures;
}

function prune_(props, state, since) {
  const cutoff = since.getTime() - 2 * DAY_MS;
  Object.keys(state)
    .filter(
      (key) => key.startsWith(DONE_PREFIX) && Date.parse(state[key]) < cutoff,
    )
    .forEach((key) => props.deleteProperty(key));
}

function report_(plan, now, dryRun, failed) {
  const rejected = new Set(failed.map((item) => item.unit));
  return {
    at: now.toISOString(),
    dryRun,
    created: plan.units
      .map((unit) => unit.summary)
      .filter((summary) => !rejected.has(summary)),
    alreadyInWallet: Object.keys(plan.adopted).length,
    waiting: plan.waiting,
    failed,
  };
}

function notify_(report) {
  const late = report.waiting.filter(
    (item) => item.hours >= PENDING_ALERT_HOURS,
  );
  if (!late.length && !report.failed.length) return;
  const props = PropertiesService.getUserProperties();
  const today = day_(report.at);
  if (props.getProperty(LAST_MAIL) === today) return;
  const lines = [];
  if (report.failed.length) {
    lines.push(
      "Movements Wallet rejected while copying them (retried every hour):",
      "",
    );
    report.failed.forEach(({ unit, error }) =>
      lines.push(
        `- ${day_(unit.date)} ${unit.account}: ${unit.amount} € "${unit.note}" (${error})`,
      ),
    );
    lines.push("");
  }
  if (late.length) {
    lines.push(
      "Revolut movements still pending at the bank, copied once Revolut confirms them:",
      "",
    );
    late.forEach((item) =>
      lines.push(
        `- ${day_(item.date)} ${item.account}: ${item.amount} € "${item.note}"`,
      ),
    );
  }
  MailApp.sendEmail(
    Session.getEffectiveUser().getEmail(),
    "Wallet: check the Revolut sync",
    lines.join("\n"),
  );
  props.setProperty(LAST_MAIL, today);
}

function bankLabelId_(wallet) {
  const label = wallet
    .list("labels", {})
    .find((item) => item.name === BANK_LABEL);
  return label
    ? label.id
    : wallet.call("post", "labels", null, { name: BANK_LABEL }).label.id;
}

function walletClient_(token) {
  if (!token) throw new Error("Missing WALLET_TOKEN script property");
  const call = (method, path, params, body) => {
    const query = params
      ? `?${Object.entries(params)
          .map(
            ([key, value]) =>
              `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
          )
          .join("&")}`
      : "";
    for (let attempt = 0; ; attempt += 1) {
      const response = UrlFetchApp.fetch(`${API_URL}/${path}${query}`, {
        method,
        contentType: "application/json",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        payload: body === undefined ? undefined : JSON.stringify(body),
        muteHttpExceptions: true,
      });
      const code = response.getResponseCode();
      const wait = Number(response.getHeaders()["Retry-After"] || 0);
      if (code === 429 && attempt < 3 && wait <= MAX_RETRY_WAIT_SECONDS) {
        Utilities.sleep(Math.max(wait, 1) * 1000);
        continue;
      }
      const text = response.getContentText();
      const batchFailure =
        method === "post" &&
        path === "records" &&
        (code === 400 || code === 500) &&
        text.includes('"results"');
      if (code >= 300 && !batchFailure)
        throw new Error(
          `${method.toUpperCase()} ${path} -> ${code}: ${text.slice(0, 500)}`,
        );
      return JSON.parse(text);
    }
  };
  const list = (path, params) => {
    const items = new Map();
    for (let offset = 0; offset !== undefined && offset !== null; ) {
      const page = call("get", path, { ...params, limit: 200, offset });
      page[path].forEach((item) => items.set(item.id, item));
      offset = page.nextOffset;
    }
    return [...items.values()];
  };
  return { call, list };
}

function day_(iso) {
  return Utilities.formatDate(
    new Date(iso),
    Session.getScriptTimeZone(),
    "yyyy-MM-dd",
  );
}
