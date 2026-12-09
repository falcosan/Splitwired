const API_URL = "https://rest.budgetbakers.com/wallet/v1/api";
const LOOKBACK_DAYS = 60;
const MATCH_DAYS = 5;
const BANK_LABEL = "Revolut";
const PENDING_ALERT_HOURS = 120;
const MAX_RETRY_WAIT_SECONDS = 30;
const DONE_PREFIX = "done:";
const CUTOVER = "CUTOVER";
const OWN_ACCOUNTS = "OWN_ACCOUNTS";
const LAST_MAIL = "mail:last";
const LABEL_ID = "label:id";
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
    if (report.error) throw new Error(report.error);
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
  const cutover = cutover_(config);
  const pairs = pairAccounts_(wallet.list("accounts", {}));
  const labelId = state[LABEL_ID] || bankLabelId_(wallet, props, false);
  const records = (side, from) =>
    wallet.list("records", {
      accountId: pairs.map((pair) => pair[side].id).join(","),
      recordType: "expense",
      recordDate: `gte.${from.toISOString()}`,
      sortBy: "+recordDate",
      convertTo: "EUR",
    });
  const manualRecords = records(
    "manual",
    new Date(since.getTime() - MATCH_DAYS * DAY_MS),
  );
  const plan = plan_({
    pairs,
    bankRecords: records("bank", since),
    state,
    since,
    ownAccounts,
    cutover,
    now,
    existing: existingRecords_(manualRecords, labelId),
  });
  const copied = () => plan.units.filter((unit) => dryRun || unit.created);
  let failed = [];
  let balances = [];
  let error = "";
  try {
    if (!dryRun) {
      if (Object.keys(plan.adopted).length) props.setProperties(plan.adopted);
      failed = execute_(wallet, props, plan.units);
      prune_(props, state, since);
    }
    balances = balances_(pairs, manualRecords, copied(), now);
    if (!dryRun && balances.length) {
      const response = wallet.call(
        "patch",
        "accounts",
        { returnData: "false" },
        balances.map(({ id, initialBalance }) => ({ id, initialBalance })),
      );
      const rejected = (response.results || []).filter(
        (result) => !result.success,
      );
      if (rejected.length)
        throw new Error(
          `Wallet rejected balance updates: ${JSON.stringify(rejected)}`,
        );
    }
  } catch (caught) {
    console.error(caught.stack);
    error = caught.message;
  }
  return report_(plan, now, dryRun, copied(), failed, balances, error);
}

function balances_(pairs, manualRecords, copies, now) {
  const month = day_(now.toISOString()).slice(0, 7);
  const cents = (value) => Math.round(Number((value * 100).toPrecision(12)));
  const records = [
    ...manualRecords,
    ...copies.map(({ body }) => ({
      ...body,
      convertedAmount: { value: body.amount.value },
    })),
  ];
  return pairs.flatMap(({ manual }) => {
    const { initial, currentBalance, currencyCode } = manual.balance || {};
    if (
      typeof initial !== "number" ||
      typeof currentBalance !== "number" ||
      currencyCode !== "EUR"
    )
      throw new Error(`No EUR balance for ${manual.name}`);
    const spent = records
      .filter(
        (record) =>
          record.accountId === manual.id &&
          record.recordState !== "void" &&
          day_(record.recordDate).slice(0, 7) === month,
      )
      .reduce((sum, record) => {
        if (typeof record.convertedAmount?.value !== "number")
          throw new Error(
            `No EUR amount for ${manual.name} record ${record.id}`,
          );
        return sum + cents(Math.abs(record.convertedAmount.value));
      }, 0);
    const current = copies
      .filter(({ body }) => body.accountId === manual.id)
      .reduce(
        (sum, { body }) => sum + cents(body.amount.value),
        cents(currentBalance),
      );
    if (current === -spent) return [];
    return [
      {
        id: manual.id,
        initialBalance: (cents(initial) - spent - current) / 100,
        summary: {
          account: manual.name,
          spent: spent / 100,
          from: current / 100,
        },
      },
    ];
  });
}

function ownAccounts_(config) {
  if (config[OWN_ACCOUNTS] === undefined)
    throw new Error(
      `Add the ${OWN_ACCOUNTS} script property: your other IBANs, comma-separated`,
    );
  return config[OWN_ACCOUNTS].replace(/\s/g, "").split(",").filter(Boolean);
}

function cutover_(config) {
  const cutover = Date.parse(config[CUTOVER]);
  if (Number.isNaN(cutover))
    throw new Error(
      `Add the ${CUTOVER} script property: a date like 2026-11-30T13:51:46Z`,
    );
  return cutover;
}

function pairAccounts_(accounts) {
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
  return pairs;
}

function plan_({
  pairs,
  bankRecords,
  state,
  since,
  ownAccounts,
  cutover,
  now,
  existing,
}) {
  const byBank = Object.fromEntries(pairs.map((pair) => [pair.bank.id, pair]));
  const markOf = (record) => state[DONE_PREFIX + record.id];
  const claim = (records) =>
    claim_(existing, records, (record) => byBank[record.accountId].manual.id);
  const open = bankRecords.filter(
    (record) =>
      record.recordState !== "void" &&
      !markOf(record) &&
      !isExcluded_(record, ownAccounts),
  );
  const done = bankRecords.filter(markOf);
  const loaded = new Set(bankRecords.map((record) => DONE_PREFIX + record.id));
  const linked = new Set(
    Object.keys(state)
      .filter(
        (key) =>
          key.startsWith(DONE_PREFIX) &&
          (loaded.has(key) || Date.parse(markParts_(state[key]).date) < since),
      )
      .map((key) => markParts_(state[key]).id),
  );
  Object.values(existing)
    .flat()
    .forEach((entry) => {
      if (linked.has(entry.id)) entry.claimed = true;
    });
  claim(done.filter((record) => !markParts_(markOf(record)).id));
  const matched = claim(
    open.filter((record) => record.recordState !== "uncleared"),
  );
  const units = [];
  const waiting = [];
  const adopted = {};
  const paired = [];

  for (const record of open) {
    const pair = byBank[record.accountId];
    if (Date.parse(record.recordDate) <= cutover) continue;
    const value = record.amount.value;
    const mark = DONE_PREFIX + record.id;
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
    const entry = matched.get(record);
    if (entry) {
      adopted[mark] = doneMark_(record.recordDate, entry.id);
      if (!entry.copy)
        paired.push({ ...summary, with: new Date(entry.time).toISOString() });
      continue;
    }
    const body = {
      accountId: pair.manual.id,
      amount: { value },
      recordDate: record.recordDate,
      ...(record.note ? { note: record.note } : {}),
      ...(record.counterParty ? { counterParty: record.counterParty } : {}),
      ...(record.category ? { categoryId: record.category.id } : {}),
    };
    units.push({
      mark,
      body,
      summary: {
        ...summary,
        kind: record.category ? record.category.name : "",
      },
    });
  }
  return { units, waiting, adopted, paired };
}

function isExcluded_(record, ownAccounts) {
  return (
    Boolean(record.transfer) ||
    ownAccounts.some((iban) => (record.counterParty || "").includes(iban))
  );
}

function existingRecords_(records, labelId) {
  const existing = {};
  for (const record of records) {
    if (record.recordState === "void" || record.transfer) continue;
    const key = matchKey_(record.accountId, record.amount.value);
    if (!existing[key]) existing[key] = [];
    existing[key].push({
      id: record.id,
      time: Date.parse(record.recordDate),
      copy: (record.labels || []).some((label) => label.id === labelId),
    });
  }
  return existing;
}

function claim_(existing, records, manualOf) {
  const claimed = new Map();
  records
    .flatMap((record) =>
      (existing[matchKey_(manualOf(record), record.amount.value)] || []).map(
        (entry) => ({
          record,
          entry,
          gap: Math.abs(entry.time - Date.parse(record.recordDate)),
        }),
      ),
    )
    .filter(
      ({ entry, gap }) =>
        !entry.claimed && gap <= (entry.copy ? 0 : MATCH_DAYS * DAY_MS),
    )
    .sort((a, b) => a.gap - b.gap)
    .forEach(({ record, entry }) => {
      if (claimed.has(record) || entry.claimed) return;
      entry.claimed = true;
      claimed.set(record, entry);
    });
  return claimed;
}

function matchKey_(accountId, value) {
  return `${accountId}|${value}`;
}

function doneMark_(date, id) {
  return `${date} ${id}`;
}

function markParts_(mark) {
  const [date, id] = mark.split(" ");
  return { date, id };
}

function execute_(wallet, props, units) {
  const failures = [];
  if (!units.length) return failures;
  const labelIds = [bankLabelId_(wallet, props, true)];
  for (let start = 0; start < units.length; start += 50) {
    const batch = units.slice(start, start + 50);
    const response = wallet.call(
      "post",
      "records",
      { returnData: "false" },
      batch.map((unit) => ({ ...unit.body, labelIds })),
    );
    const results = Object.fromEntries(
      response.results.map((result) => [result.inputIndex, result]),
    );
    const done = {};
    batch.forEach((unit, index) => {
      const result = results[index] || {};
      if (result.success) {
        done[unit.mark] = doneMark_(unit.body.recordDate, result.id);
        unit.created = true;
      } else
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
  const cutoff = since.getTime() - (2 * MATCH_DAYS + 2) * DAY_MS;
  Object.keys(state)
    .filter(
      (key) =>
        key.startsWith(DONE_PREFIX) &&
        Date.parse(markParts_(state[key]).date) < cutoff,
    )
    .forEach((key) => props.deleteProperty(key));
}

function report_(plan, now, dryRun, created, failed, balances, error) {
  return {
    at: now.toISOString(),
    dryRun,
    created: created.map((unit) => unit.summary),
    alreadyInWallet: Object.keys(plan.adopted).length,
    paired: plan.paired,
    waiting: plan.waiting,
    balances: balances.map((item) => item.summary),
    failed,
    error,
  };
}

function notify_(report) {
  const late = report.waiting.filter(
    (item) => item.hours >= PENDING_ALERT_HOURS,
  );
  const props = PropertiesService.getUserProperties();
  const today = day_(report.at);
  const alert =
    (late.length > 0 || report.failed.length > 0) &&
    props.getProperty(LAST_MAIL) !== today;
  if (!alert && !report.paired.length) return;
  const lines = [];
  if (report.paired.length) {
    lines.push(
      `Revolut movements not copied because they match one you entered by hand (same amount, up to ${MATCH_DAYS} days apart):`,
      "",
    );
    report.paired.forEach((item) =>
      lines.push(
        `- ${day_(item.date)} ${item.account}: ${item.amount} € "${item.note}", your entry of ${day_(item.with)}`,
      ),
    );
    lines.push("");
  }
  if (alert && report.failed.length) {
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
  if (alert && late.length) {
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
  if (alert) props.setProperty(LAST_MAIL, today);
}

function bankLabelId_(wallet, props, create) {
  const stored = props.getProperty(LABEL_ID);
  const labels = wallet.list("labels", {});
  const label = stored
    ? labels.find((item) => item.id === stored)
    : labels.find((item) => item.name === BANK_LABEL);
  const id = label
    ? label.id
    : create
      ? wallet.call("post", "labels", null, { name: BANK_LABEL }).label.id
      : "";
  if (id && id !== stored) props.setProperty(LABEL_ID, id);
  return id;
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
      const retryAfter = Object.entries(response.getHeaders()).find(
        ([name]) => name.toLowerCase() === "retry-after",
      );
      const wait = Number(retryAfter?.[1] || 0);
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
    for (let offset = 0; offset !== null;) {
      const page = call("get", path, { ...params, limit: 200, offset });
      page[path].forEach((item) => items.set(item.id, item));
      const next = page.nextOffset ?? null;
      if (next !== null && !(Number.isInteger(next) && next > offset))
        throw new Error(`GET ${path}: nextOffset ${next} after ${offset}`);
      offset = next;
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
