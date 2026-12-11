(function () {
  "use strict";

  const MIN_YEAR = 2020;
  const calendarDay = new Intl.DateTimeFormat("en", {
    timeZone: document.currentScript.dataset.timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  const TODAY = localDay();
  const MAX_YEAR = new Date(TODAY).getUTCFullYear();
  const CURRENT_MONTH = new Date(TODAY).getUTCMonth() + 1;
  const PAGE_SIZE = 50;
  const SKELETON_ROWS = 6;
  const MAX_TOASTS = 4;
  const TOAST_DURATION = { info: 4000, error: 8000 };
  const CACHE_TTL = 5 * 60 * 1000;
  const INDEX_TTL = 30 * 60 * 1000;
  const TOP_SLICES = 5;
  const SLICE_GAP = 0.5;
  const NICE_STEPS = [1, 2, 5];
  const MIN_INTERVALS = 3;
  const MAX_INTERVALS = 6;
  const COMPACT_FROM = 1e4;
  const CENT = 0.01;
  const SMALLEST_SHARE = 0.001;
  const MONTH_SLOTS = 31;
  const YEAR_SLOTS = 12 * MONTH_SLOTS;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const DAY_MS = 864e5;
  const ACCOUNT_KEY = "splitwired:account";
  const BLOB_TTL = 60 * 1000;

  const $ = (id) => document.getElementById(id);
  const storage = (() => {
    try {
      return localStorage;
    } catch {
      return null;
    }
  })();
  const fmtCount = new Intl.NumberFormat("en").format;
  const plural = (count, word) =>
    fmtCount(count) + " " + word + (count === 1 ? "" : "s");
  const fmtMoney = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
  }).format;
  const fmtWhole = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format;
  const fmtCompact = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format;
  const fmtShare = new Intl.NumberFormat("en", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format;
  const fmtChange = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
    signDisplay: "exceptZero",
  }).format;
  const fmtChangeShare = new Intl.NumberFormat("en", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format;
  const monthShort = new Intl.DateTimeFormat("en", {
    month: "short",
    timeZone: "UTC",
  });
  const weekdayShort = new Intl.DateTimeFormat("en", {
    weekday: "short",
    timeZone: "UTC",
  });
  const weekdayLong = new Intl.DateTimeFormat("en", {
    weekday: "long",
    timeZone: "UTC",
  });
  const dayRange = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  const dayDate = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  const seriesColor = (series) => "var(--series-" + series + ")";
  const range = (from, to) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const lastMonth = (year) => (year === MAX_YEAR ? CURRENT_MONTH : 12);
  const cents = (value) => Math.round(value * 100) / 100;
  const ahead = ({ future, count }) => Boolean(future) && !count;
  const shareOf = (part, total) =>
    part > 0 && part / total < SMALLEST_SHARE
      ? "<" + fmtShare(SMALLEST_SHARE)
      : fmtShare(part / total);
  const fold = (text) =>
    text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replaceAll("ς", "σ");
  const inCategory = (row, category) =>
    !category || String(row.categoryId) === category;
  const sumCost = (rows) =>
    rows.reduce((sum, row) => sum + Number(row.Cost), 0);
  const isoDay = (time) => new Date(time).toISOString().slice(0, 10);
  const fullDay = (day) => dayDate.format(Date.parse(day));
  const dayTick = (day) => (day === 1 || day % 5 === 0 ? String(day) : "");
  const periodStart = ({ year, month }) => Date.UTC(year, (month || 1) - 1, 1);
  const periodDays = ({ year, month }) =>
    (Date.UTC(month ? year : year + 1, month || 0, 1) -
      periodStart({ year, month })) /
    DAY_MS;
  const periodName = ({ year, month }) =>
    month
      ? monthShort.format(Date.UTC(year, month - 1)) + " " + year
      : String(year);

  const state = {
    filters: readFilters(),
    accounts: [],
    table: [],
    days: 1,
    period: { year: null, month: null },
    comparison: null,
    index: { status: "idle", rows: [], error: "", at: 0 },
    shownOther: PAGE_SIZE,
    loaded: false,
    shown: PAGE_SIZE,
    status: "pending",
    error: "",
    exporting: false,
  };
  const cache = new Map();
  const haystacks = new WeakMap();
  const categoryNames = new Map();
  let searchId = 0;

  function localDay() {
    const { year, month, day } = Object.fromEntries(
      calendarDay
        .formatToParts()
        .map(({ type, value }) => [type, Number(value)]),
    );
    return Date.UTC(year, month - 1, day);
  }

  function readFilters(search = location.search) {
    const query = new URLSearchParams(search);
    const number = (key, fallback, min, max) => {
      if (!query.has(key)) return fallback;
      const value = parseInt(query.get(key), 10);
      return value >= min && value <= max ? value : null;
    };
    const year = number("year", MAX_YEAR, MIN_YEAR, MAX_YEAR);
    return {
      year,
      month: year ? number("month", CURRENT_MONTH, 1, lastMonth(year)) : null,
      account: query.get("account") || null,
      category: query.get("category") || null,
      compare: query.get("compare") || "none",
      text: query.get("q") || "",
    };
  }

  function defaultAccount() {
    const saved = storage?.getItem(ACCOUNT_KEY);
    return state.accounts.some(({ id }) => id === saved)
      ? saved
      : (state.accounts[0]?.id ?? null);
  }

  function settleFilters() {
    const { accounts, filters } = state;
    if (accounts.length && !accounts.some(({ id }) => id === filters.account)) {
      filters.account = defaultAccount();
    }
    if (!comparison()) filters.compare = "none";
  }

  function writeFilters(push = false) {
    const { year, month, account, category, compare, text } = state.filters;
    const query = new URLSearchParams();
    if (year !== MAX_YEAR || month !== CURRENT_MONTH) {
      query.set("year", year || "all");
      if (year) query.set("month", month || "all");
    }
    if (account && account !== defaultAccount()) query.set("account", account);
    if (category) query.set("category", category);
    if (compare !== "none") query.set("compare", compare);
    if (text) query.set("q", text);
    const search = query.toString() && "?" + query;
    const method =
      push && search !== location.search ? "pushState" : "replaceState";
    try {
      history[method](null, "", search || location.pathname);
    } catch (err) {
      if (err.name !== "SecurityError") throw err;
    }
  }

  async function requestJson(url, options, isValid) {
    const response = await fetch(url, options);
    if (response.redirected) {
      location.reload();
      throw new Error("Session expired");
    }
    const body = (await response.json().catch(() => null)) ?? {};
    if (!response.ok || !isValid(body)) {
      throw new Error(body.error || "Something went wrong");
    }
    return body;
  }

  function postExpenses(payload, isValid) {
    return requestJson(
      "/expenses",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      isValid,
    );
  }

  function categories() {
    const { category } = state.filters;
    const options = categoryTotals(state.table);
    if (
      categoryNames.has(category) &&
      !options.some((cat) => String(cat.id) === category)
    ) {
      options.push({ id: category, name: categoryNames.get(category) });
    }
    return options.sort((a, b) => a.name.localeCompare(b.name));
  }

  function visibleRows(table = state.table) {
    const { category } = state.filters;
    return category ? table.filter((row) => inCategory(row, category)) : table;
  }

  function searchTerms() {
    return fold(state.filters.text).split(/\s+/).filter(Boolean);
  }

  function matches(row, terms) {
    if (!haystacks.has(row)) {
      haystacks.set(
        row,
        fold(
          [
            row.Description,
            row.Category,
            row.Account,
            fullDay(row.day),
            row.Cost,
            String(row.Cost).replace(".", ","),
          ].join(" "),
        ),
      );
    }
    return terms.every((term) => haystacks.get(row).includes(term));
  }

  function scoped() {
    const { year, month } = state.period;
    const { account, category } = state.filters;
    const prefix = year
      ? year + (month ? "-" + String(month).padStart(2, "0") : "")
      : "";
    return (row) =>
      row.accountId === account &&
      row.day.startsWith(prefix) &&
      inCategory(row, category);
  }

  function marked(text, terms) {
    if (!terms.length) return text;
    const chars = [...text.normalize("NFC")];
    const pieces = chars.map(fold);
    const plain = pieces.join("");
    const owner = pieces.flatMap((piece, i) => Array(piece.length).fill(i));
    const hit = new Set();
    for (const term of terms) {
      for (
        let at = plain.indexOf(term);
        at !== -1;
        at = plain.indexOf(term, at + 1)
      ) {
        for (let i = at; i < at + term.length; i++) hit.add(owner[i]);
      }
    }
    const fragment = document.createDocumentFragment();
    for (let from = 0, to = 1; to <= chars.length; to++) {
      if (to < chars.length && hit.has(to) === hit.has(from)) continue;
      const piece = chars.slice(from, to).join("");
      const mark = document.createElement("mark");
      mark.textContent = piece;
      fragment.append(hit.has(from) ? mark : piece);
      from = to;
    }
    return fragment;
  }

  function adjacent(step) {
    const { year, month } = state.filters;
    if (!year) return null;
    const start = new Date(
      Date.UTC(year, month ? month - 1 + step : 12 * step),
    );
    const period = {
      year: start.getUTCFullYear(),
      month: month && start.getUTCMonth() + 1,
    };
    return period.year >= MIN_YEAR && periodStart(period) <= TODAY
      ? period
      : null;
  }

  function comparisons() {
    return [
      { value: "previous", period: adjacent(-1) },
      { value: "next", period: adjacent(1) },
    ].filter(
      ({ period }) =>
        period &&
        periodStart(period) + (periodDays(period) - 1) * DAY_MS < TODAY,
    );
  }

  function comparison() {
    return comparisons().find(({ value }) => value === state.filters.compare);
  }

  function firstYear() {
    return state.period.year ?? Number(state.table[0].day.slice(0, 4));
  }

  function firstDay() {
    return periodStart({ year: firstYear(), month: state.period.month });
  }

  function lastDay() {
    return firstDay() + (state.days - 1) * DAY_MS;
  }

  function lastYear() {
    return Number(state.table.at(-1).day.slice(0, 4));
  }

  function compared() {
    const base = state.comparison;
    if (!base) return null;
    const cutoff = new Date(lastDay());
    const first = periodStart(base.period);
    const last = first + (periodDays(base.period) - 1) * DAY_MS;
    const month = base.period.month
      ? base.period.month - 1
      : cutoff.getUTCMonth();
    const end =
      state.days < periodDays(state.period)
        ? Math.min(
            Date.UTC(base.period.year, month, cutoff.getUTCDate()),
            Date.UTC(base.period.year, month + 1, 0),
            last,
          )
        : last;
    const name = periodName(base.period);
    return {
      period: base.period,
      name,
      label: end < last ? dayRange.formatRange(first, end) : name,
      days: (end - first) / DAY_MS + 1,
      table: base.table,
      rows: base.table.filter((row) => row.day <= isoDay(end)),
      last: isoDay(last),
    };
  }

  function renderCount(rows) {
    const count = $("expense-count");
    count.hidden = state.status === "error";
    if (!state.loaded) {
      count.innerHTML =
        '<span class="skeleton-text pulse" aria-hidden="true">00 expenses</span>';
      return;
    }
    count.textContent = plural(rows.length, "expense");
  }

  function renderFilters() {
    const { year, month, account, category } = state.filters;
    $("period-select").value = [year, month].filter(Boolean).join("-");
    for (const [id, step] of [
      ["prev-btn", -1],
      ["next-btn", 1],
    ]) {
      const period = adjacent(step);
      if (!period && document.activeElement === $(id)) {
        $("period-select").focus();
      }
      $(id).disabled = !period;
      $(id).title = period ? periodName(period) : "";
    }
    $("account-select").value = account || "";

    const options = categories();
    const select = $("category-select");
    select.replaceChildren(
      new Option("All categories", ""),
      ...options.map((cat) => new Option(cat.name, cat.id)),
    );
    select.value = category || "";
    select.disabled = state.status !== "ready" || !options.length;

    const periods = comparisons();
    const compareSelect = $("compare-select");
    compareSelect.replaceChildren(
      new Option("No comparison", "none"),
      ...periods.map(
        ({ value, period }) => new Option(periodName(period), value),
      ),
    );
    compareSelect.value = comparison()?.value ?? "none";
    compareSelect.disabled = !periods.length;

    const input = $("search-input");
    if (input.value !== state.filters.text) input.value = state.filters.text;
    $("reset-btn").hidden = !location.search;
  }

  function expenseRow(row, terms) {
    const item = $("expense-row").content.cloneNode(true);
    item
      .querySelector(".row-title")
      .append(marked(row.Description || row.Category, terms));
    item
      .querySelector(".row-meta")
      .append(marked(row.Category + " · " + row.Account, terms));
    const badge = item.querySelector(".badge");
    badge.hidden = row.Currency === "EUR";
    badge.textContent = row.Currency.replace(" > ", " → ");
    item.querySelector(".amount").textContent = fmtMoney(Number(row.Cost));
    return item;
  }

  function tally(rows) {
    return plural(rows.length, "expense") + " · " + fmtMoney(sumCost(rows));
  }

  function dayLabel(day) {
    const time = Date.parse(day);
    if (time === TODAY) return "Today,";
    if (time === TODAY - DAY_MS) return "Yesterday,";
    return weekdayShort.format(time);
  }

  function dayGroup(name, total, items) {
    const group = $("day-group").content.firstElementChild.cloneNode(true);
    const [label, sum] = group.querySelector(".day-head").children;
    label.append(...name);
    sum.append(total);
    group.querySelector("ul").append(...items);
    return group;
  }

  function latest(rows, shown, terms, cumulative) {
    let running = 0;
    const totals = new Map(
      [...Map.groupBy(rows, (row) => row.day)].map(([day, items]) => {
        const total = sumCost(items);
        running += total;
        return [day, { total, soFar: running }];
      }),
    );
    const days = Map.groupBy(rows.slice(-shown).reverse(), (row) => row.day);
    return [...days].map(([day, items]) => {
      const { total, soFar } = totals.get(day);
      const group = dayGroup(
        [dayLabel(day) + " ", marked(fullDay(day), terms)],
        cumulative
          ? "Day\u00a0" +
              fmtMoney(total) +
              "\u00a0· Total\u00a0" +
              fmtMoney(soFar)
          : fmtMoney(total),
        items.map((row) => expenseRow(row, terms)),
      );
      group.dataset.day = day;
      return group;
    });
  }

  function skeletonGroup() {
    const name = document.createElement("span");
    name.className = "skeleton-text pulse";
    name.textContent = "Mon 1 December 2026";
    const group = dayGroup(
      [name],
      "",
      Array.from({ length: SKELETON_ROWS }, () =>
        $("skeleton-row").content.cloneNode(true),
      ),
    );
    group.setAttribute("aria-hidden", "true");
    return group;
  }

  function renderList(rows, showData, terms) {
    const list = $("expense-list");
    const skeleton = !state.loaded && state.status === "pending";
    const searching = terms.length > 0;
    list.replaceChildren(
      ...(skeleton
        ? [skeletonGroup()]
        : latest(rows, state.shown, terms, true)),
    );
    list.hidden = !skeleton && !rows.length;
    $("list-title").textContent = searching
      ? "Within your filters"
      : "Transactions";
    $("list-caption").textContent = searching && rows.length ? tally(rows) : "";
    $("status-empty").hidden = !showData || rows.length > 0;
    $("status-empty").querySelector("p").textContent = searching
      ? "No matches within your filters."
      : "No expenses match your filters.";
    $("load-more").hidden = !showData || rows.length <= state.shown;
  }

  function renderOthers(terms, showData) {
    const section = $("other-results");
    section.hidden = !showData || !terms.length;
    if (section.hidden) return;
    const { status, rows, error } = state.index;
    const within = scoped();
    const found = rows.filter((row) => !within(row) && matches(row, terms));
    const list = $("other-list");
    list.replaceChildren(...latest(found, state.shownOther, terms));
    list.hidden = !found.length;
    $("other-caption").textContent =
      status === "ready" || rows.length
        ? found.length
          ? tally(found)
          : "No other matches"
        : status === "error"
          ? ""
          : "Searching all expenses…";
    $("other-error").hidden = status !== "error";
    $("other-error").firstElementChild.textContent = error;
    $("other-more").hidden = found.length <= state.shownOther;
  }

  function categoryTotals(rows) {
    return [...Map.groupBy(rows, (row) => row.categoryId)].map(
      ([id, items]) => ({
        id,
        name: items[0].Category,
        total: sumCost(items),
        count: items.length,
      }),
    );
  }

  function bucketize(rows, keys, keyOf, describe) {
    const buckets = new Map(
      keys.map((key) => [key, { ...describe(key), total: 0, count: 0 }]),
    );
    for (const row of rows) {
      const bucket = buckets.get(keyOf(row));
      if (!bucket) continue;
      bucket.total += Number(row.Cost);
      bucket.count += 1;
    }
    return [...buckets.values()];
  }

  function openPeriod(period) {
    changeFilter(period);
    $("period-select").focus();
  }

  function openDay(day) {
    const rows = visibleRows();
    state.shown = Math.max(
      state.shown,
      rows.length - rows.findIndex((row) => row.day === day),
    );
    render();
    const group = $("expense-list").querySelector('[data-day="' + day + '"]');
    const heading = group.querySelector("h3");
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    group.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }

  function trendBuckets(rows) {
    const { year, month } = state.period;
    if (year && month) {
      const name = monthShort.format(Date.UTC(year, month - 1));
      return bucketize(
        rows,
        range(1, new Date(Date.UTC(year, month, 0)).getUTCDate()),
        (row) => Number(row.day.slice(8, 10)),
        (day) => {
          const time = Date.UTC(year, month - 1, day);
          return {
            tick: dayTick(day),
            title: day + " " + name + " " + year,
            future: time > TODAY,
            open: () => openDay(isoDay(time)),
          };
        },
      );
    }
    if (year) {
      return bucketize(
        rows,
        range(1, 12),
        (row) => Number(row.day.slice(5, 7)),
        (m) => {
          const name = monthShort.format(Date.UTC(year, m - 1));
          const future = Date.UTC(year, m - 1) > TODAY;
          return {
            tick: name,
            title: name + " " + year,
            future,
            open: future ? null : () => openPeriod({ month: m }),
          };
        },
      );
    }
    return bucketize(
      rows,
      range(firstYear(), lastYear()),
      (row) => Number(row.day.slice(0, 4)),
      (y) => ({
        tick: String(y),
        title: String(y),
        future: y > MAX_YEAR,
        open:
          y < MIN_YEAR || y > MAX_YEAR ? null : () => openPeriod({ year: y }),
      }),
    );
  }

  function weekdayBuckets(rows) {
    const first = (new Date(firstDay()).getUTCDay() + 6) % 7;
    return bucketize(
      rows,
      range(0, 6),
      (row) => (new Date(row.day).getUTCDay() + 6) % 7,
      (index) => {
        const monday = Date.UTC(2024, 0, 1 + index);
        const days =
          Math.floor(state.days / 7) +
          ((index - first + 7) % 7 < state.days % 7 ? 1 : 0);
        return {
          tick: weekdayShort.format(monday),
          name: weekdayLong.format(monday) + "s",
          days,
          future: !days,
        };
      },
    ).map((bucket) => ({
      ...bucket,
      total: bucket.total / (bucket.days || 1),
      title: bucket.name + " · " + plural(bucket.days, "day"),
    }));
  }

  function axis(value) {
    const top = Math.max(value, MIN_INTERVALS * CENT);
    const magnitude = Math.max(10 ** (Math.floor(Math.log10(top)) - 1), CENT);
    return [1, 10]
      .flatMap((decade) => NICE_STEPS.map((nice) => nice * decade * magnitude))
      .map((step) => ({ step, count: Math.ceil(top / step) }))
      .filter(({ count }) => count >= MIN_INTERVALS && count <= MAX_INTERVALS)
      .reduce((best, next) =>
        next.step * next.count <= best.step * best.count ? next : best,
      );
  }

  function frame(chart, value, ticks) {
    const { step, count } = axis(value);
    const max = step * count;
    const format =
      max >= COMPACT_FROM ? fmtCompact : step < 1 ? fmtMoney : fmtWhole;
    chart.querySelector(".columns-plot").prepend(
      ...range(0, count).map((index) => {
        const line = document.createElement("div");
        const label = document.createElement("span");
        line.className = "gridline";
        line.style.top = (1 - index / count) * 100 + "%";
        label.textContent = format(index * step);
        line.append(label);
        return line;
      }),
    );
    chart.style.setProperty("--count", ticks.length);
    chart.querySelector(".columns-x").replaceChildren(
      ...ticks.map((bucket) => {
        const item = document.createElement("li");
        item.textContent = bucket.tick;
        item.classList.toggle("future", ahead(bucket));
        return item;
      }),
    );
    return max;
  }

  function scrubbable(columns, shows, hide) {
    let shown = null;
    const reveal = (item, hint = "") => {
      if (item === shown && !hint) return;
      shown?.classList.remove("active");
      shown = item;
      if (!shows.has(item)) return hide();
      item.classList.add("active");
      shows.get(item)(hint);
    };
    const track = (event) => {
      const { left, width } = columns.getBoundingClientRect();
      const last = columns.children.length - 1;
      const index = Math.floor(((event.clientX - left) / width) * (last + 1));
      reveal(columns.children[Math.min(Math.max(index, 0), last)]);
    };
    const dismiss = (event) => {
      if (columns.contains(event.target)) return;
      reveal(null);
      document.removeEventListener("pointerdown", dismiss);
    };
    columns.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "touch") {
        document.addEventListener("pointerdown", dismiss);
      }
      track(event);
    });
    columns.addEventListener("pointermove", track);
    columns.addEventListener("pointercancel", () => reveal(null));
    columns.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "touch") reveal(null);
    });
    columns.addEventListener("focusin", (event) =>
      reveal(event.target.closest("li")),
    );
    columns.addEventListener("focusout", () => reveal(null));
    return reveal;
  }

  function placeTooltip(tooltip, plot, center, height) {
    tooltip.hidden = false;
    const half = tooltip.offsetWidth / 2;
    tooltip.style.left =
      Math.min(Math.max(center, half), plot.clientWidth - half) + "px";
    tooltip.style.bottom = "calc(" + height + "% + 0.5rem)";
  }

  function renderColumns(container, buckets, label) {
    const chart = $("column-chart").content.firstElementChild.cloneNode(true);
    const max = frame(
      chart,
      Math.max(...buckets.map((bucket) => bucket.total)),
      buckets,
    );

    const plot = chart.querySelector(".columns-plot");
    const tooltip = plot.querySelector(".tooltip");
    const [value, caption] = tooltip.children;
    const columns = plot.querySelector("ol");
    const shows = new Map();
    let touched = false;
    let peeked = null;
    const hide = () => {
      tooltip.hidden = true;
    };
    const reveal = scrubbable(columns, shows, hide);
    columns.setAttribute("aria-label", label);
    columns.replaceChildren(
      ...buckets.map((bucket) => {
        const item = document.createElement("li");
        if (ahead(bucket)) {
          item.setAttribute("aria-hidden", "true");
          return item;
        }
        const target =
          bucket.open && bucket.count ? document.createElement("button") : item;
        const bar = document.createElement("span");
        const height = (bucket.total / max) * 100;
        const detail = bucket.title + " · " + plural(bucket.count, "expense");
        bar.style.height = bucket.total > 0 ? "max(" + height + "%, 2px)" : "0";
        target.setAttribute(
          "aria-label",
          fmtMoney(bucket.total) + ", " + detail,
        );
        target.append(bar);
        const show = (hint) => {
          peeked = hint ? bucket : null;
          value.textContent = fmtMoney(bucket.total);
          caption.textContent = detail + hint;
          placeTooltip(
            tooltip,
            plot,
            item.offsetLeft + item.offsetWidth / 2,
            height,
          );
        };
        if (target !== item) {
          target.type = "button";
          target.addEventListener("pointerdown", (event) => {
            touched = event.pointerType === "touch";
          });
          target.addEventListener("click", () => {
            const peek = touched && peeked !== bucket;
            touched = false;
            if (!peek) return bucket.open();
            reveal(item, " · Tap again to open");
          });
          item.append(target);
        }
        target.tabIndex = 0;
        shows.set(item, show);
        return item;
      }),
    );
    container.replaceChildren(chart);
  }

  function renderPace(rows, reference) {
    const chart = $("line-chart").content.firstElementChild.cloneNode(true);
    const { year, month } = state.period;
    const origin = firstYear();
    const today = isoDay(lastDay());
    const latest = rows.at(-1)?.day;
    const sources = [
      {
        period: state.period,
        origin,
        table: rows,
        last: latest > today ? latest : today,
      },
      ...(reference
        ? [
            {
              ...reference,
              origin: reference.period.year,
              table: visibleRows(reference.table),
            },
          ]
        : []),
    ];
    const size = month ? 1 : year ? MONTH_SLOTS : YEAR_SLOTS;
    const buckets = month
      ? Math.max(...sources.map(({ period }) => periodDays(period)))
      : year
        ? 12
        : lastYear() - origin + 1;
    const slots = buckets * size;
    const slotOf = (day, from) =>
      (month
        ? 0
        : (Number(day.slice(0, 4)) - from) * YEAR_SLOTS +
          (Number(day.slice(5, 7)) - 1) * MONTH_SLOTS) +
      Number(day.slice(8, 10));
    const position = (slot) => ((slot - 0.5) / slots) * 100;
    const dayName = (slot, { period, origin: from }) => {
      const at = {
        year: month ? period.year : from + Math.floor((slot - 1) / YEAR_SLOTS),
        month: month
          ? period.month
          : Math.floor(((slot - 1) % YEAR_SLOTS) / MONTH_SLOTS) + 1,
      };
      const day = month ? slot : ((slot - 1) % MONTH_SLOTS) + 1;
      return Math.min(day, periodDays(at)) + " " + periodName(at);
    };
    const series = sources.map((source) => {
      const totals = new Array(slots + 1).fill(0);
      for (const row of source.table) {
        totals[slotOf(row.day, source.origin)] += Number(row.Cost);
      }
      for (let slot = 1; slot <= slots; slot++)
        totals[slot] += totals[slot - 1];
      return { ...source, totals, end: slotOf(source.last, source.origin) };
    });
    const max = frame(
      chart,
      Math.max(...series.map(({ totals }) => totals[slots])),
      range(1, buckets).map((bucket) => ({
        tick: month
          ? dayTick(bucket)
          : year
            ? monthShort.format(Date.UTC(year, bucket - 1))
            : String(origin + bucket - 1),
      })),
    );
    const height = (value) => (value / max) * 100;
    $("pace-legend").hidden = !reference;
    if (reference) {
      $("pace-current").textContent = periodName(state.period);
      $("pace-reference").textContent = reference.name;
    }

    [...chart.querySelectorAll("polyline")].reverse().forEach((line, i) => {
      if (!series[i]) return line.remove();
      const { totals, end } = series[i];
      line.setAttribute(
        "points",
        range(1, end)
          .map((slot) => position(slot) + "," + (100 - height(totals[slot])))
          .join(" "),
      );
    });
    const now = series[0].end;
    const marker = chart.querySelector(".marker");
    marker.style.left = position(now) + "%";
    marker.style.bottom = height(series[0].totals[now]) + "%";

    const plot = chart.querySelector(".columns-plot");
    const tooltip = plot.querySelector(".tooltip");
    const crosshair = plot.querySelector(".crosshair");
    const shows = new Map();
    const hide = () => {
      tooltip.hidden = true;
      crosshair.hidden = true;
    };
    [...tooltip.children].slice(series.length).forEach((row) => row.remove());
    const columns = plot.querySelector("ol");
    columns.setAttribute("aria-label", "Cumulative spending");
    columns.replaceChildren(
      ...range(1, buckets).map((bucket) => {
        const last = bucket * size;
        const slot = now > last - size && now < last ? now : last;
        const points = series.map((item) => {
          const at = Math.min(slot, item.end);
          return { value: item.totals[at], name: dayName(at, item) };
        });
        const item = document.createElement("li");
        item.setAttribute(
          "aria-label",
          points
            .map(({ value, name }) => name + ": " + fmtMoney(value))
            .join(", "),
        );
        const show = () => {
          [...tooltip.children].forEach((row, i) => {
            row.querySelector("strong").textContent = fmtMoney(points[i].value);
            row.lastElementChild.textContent = points[i].name;
          });
          crosshair.hidden = false;
          crosshair.style.left = position(slot) + "%";
          placeTooltip(
            tooltip,
            plot,
            (position(slot) / 100) * plot.clientWidth,
            height(Math.max(...points.map(({ value }) => value))),
          );
        };
        item.tabIndex = 0;
        shows.set(item, show);
        return item;
      }),
    );
    scrubbable(columns, shows, hide);
    $("pace-chart").replaceChildren(chart);
  }

  function renderChanges(reference) {
    const now = new Map(
      categoryTotals(state.table).map((cat) => [cat.id, cat]),
    );
    const before = new Map(
      categoryTotals(reference.rows).map((cat) => [cat.id, cat]),
    );
    const changes = [...new Set([...now.keys(), ...before.keys()])]
      .map((id) => {
        const total = now.get(id)?.total ?? 0;
        const previous = before.get(id)?.total ?? 0;
        return {
          id,
          name: (now.get(id) || before.get(id)).name,
          total,
          previous,
          change: cents(total - previous),
        };
      })
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
    $("change-card").hidden = changes.length < 2;
    if (changes.length < 2) return;
    const max = Math.abs(changes[0].change);
    $("change-caption").textContent = "vs " + reference.label;
    $("change-bars").replaceChildren(
      ...changes.map(({ id, name, total, previous, change }) => {
        const item = $("bar-row").content.firstElementChild.cloneNode(true);
        const bar = item.querySelector(".bar");
        const width = max ? (Math.abs(change) / max) * 50 : 0;
        item.title =
          name + ": " + fmtMoney(total) + " vs " + fmtMoney(previous);
        nameCategory(item, { id, name });
        bar.classList.add(change > 0 ? "up" : "down");
        bar.style.width = width.toFixed(2) + "%";
        bar.style.marginLeft = (change > 0 ? 50 : 50 - width).toFixed(2) + "%";
        item.querySelector(".bar-value").textContent =
          fmtChange(change) +
          (previous > 0 ? " · " + fmtChangeShare(change / previous) : "");
        return item;
      }),
    );
  }

  function renderDelta(id, value, previous, reference) {
    const delta = $(id);
    delta.hidden = !reference;
    if (!reference) return;
    const change = cents(value - previous);
    const size = Math.abs(value - previous);
    const arrow = document.createElement("span");
    arrow.className = change > 0 ? "up" : "down";
    arrow.textContent = change > 0 ? "↑" : "↓";
    arrow.setAttribute("role", "img");
    arrow.setAttribute("aria-label", change > 0 ? "Up" : "Down");
    delta.title = fmtMoney(previous) + " in " + reference.label;
    delta.replaceChildren(
      ...(change
        ? [
            arrow,
            " " +
              (previous > 0 ? fmtShare(size / previous) : fmtMoney(size)) +
              " vs " +
              reference.label,
          ]
        : ["Same as " + reference.label]),
    );
  }

  function selectCategory(id) {
    state.filters.category = id || null;
    state.shown = PAGE_SIZE;
    writeFilters(true);
    render();
  }

  function nameCategory(item, { id, name }) {
    const button = item.querySelector(".bar-name button");
    const pressed = state.filters.category === String(id);
    button.textContent = name;
    button.dataset.category = id;
    button.setAttribute("aria-pressed", String(pressed));
    button.addEventListener("click", () => {
      const list = item.parentElement;
      selectCategory(pressed ? null : String(id));
      [...list.querySelectorAll("button")]
        .find((other) => other.dataset.category === String(id))
        ?.focus();
    });
  }

  function barRow(category, value, max, text, onHover) {
    const item = $("bar-row").content.firstElementChild.cloneNode(true);
    item.title =
      category.name +
      ": " +
      fmtMoney(category.total) +
      " · " +
      plural(category.count, "expense");
    nameCategory(item, category);
    item.querySelector(".bar").style.width =
      ((value / max) * 100).toFixed(2) + "%";
    item.querySelector(".bar-value").textContent = text;
    item.addEventListener("pointerenter", () => onHover(category));
    item.addEventListener("pointerleave", () => onHover(null));
    return item;
  }

  function renderCategories() {
    const categories = categoryTotals(state.table).sort(
      (a, b) => b.total - a.total,
    );
    const total = sumCost(state.table);
    const split = categories.length > 1 && total > 0;
    $("category-card").hidden = !split;
    $("count-card").hidden = !split;
    if (!split) return;
    const chosen = categories.findIndex(
      (cat) => String(cat.id) === state.filters.category,
    );
    const color = (index) => seriesColor(index < TOP_SLICES ? index + 1 : 0);

    let offset = 0;
    const circles = categories.map((cat, i) => {
      const length = (cat.total / total) * 100;
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "50");
      circle.setAttribute("cy", "50");
      circle.setAttribute("r", "40");
      circle.setAttribute("pathLength", "100");
      circle.setAttribute(
        "stroke-dasharray",
        length - Math.min(SLICE_GAP, length / 2) + " 100",
      );
      circle.setAttribute("stroke-dashoffset", String(-offset));
      circle.style.stroke = color(i);
      circle.addEventListener("pointerenter", () => highlight(i));
      circle.addEventListener("pointerleave", () => highlight(chosen));
      circle.addEventListener("click", () =>
        selectCategory(i === chosen ? null : String(cat.id)),
      );
      offset += length;
      return circle;
    });

    function highlight(index) {
      const cat = categories[index];
      circles.forEach((circle, i) =>
        circle.classList.toggle("dim", Boolean(cat) && i !== index),
      );
      $("donut-value").textContent = fmtMoney(cat ? cat.total : total);
      $("donut-label").textContent = cat ? cat.name : "Total";
      $("donut-share").textContent = cat ? shareOf(cat.total, total) : "";
    }

    const hover = (cat) => highlight(cat ? categories.indexOf(cat) : chosen);
    $("donut-slices").replaceChildren(...circles);
    highlight(chosen);

    $("spending-bars").replaceChildren(
      ...categories.map((cat, i) => {
        const item = barRow(
          cat,
          cat.total,
          categories[0].total,
          fmtMoney(cat.total) + " · " + shareOf(cat.total, total),
          hover,
        );
        const swatch = item.querySelector(".swatch");
        swatch.hidden = false;
        swatch.style.backgroundColor = color(i);
        return item;
      }),
    );

    const byCount = categories.toSorted((a, b) => b.count - a.count);
    $("count-bars").replaceChildren(
      ...byCount.map((cat) =>
        barRow(cat, cat.count, byCount[0].count, fmtCount(cat.count), hover),
      ),
    );
  }

  function renderSummary(rows, showData) {
    const reference = compared();
    const total = sumCost(rows);
    const referenceTotal = reference
      ? sumCost(visibleRows(reference.table))
      : 0;
    const ready =
      showData && (state.table.length > 0 || Boolean(reference?.table.length));
    $("summary").hidden = !ready;
    $("charts").hidden = !ready;
    if (!ready) return;

    const earlier = reference ? visibleRows(reference.rows) : [];
    const previous = sumCost(earlier);
    $("summary-total").textContent = fmtMoney(total);
    $("summary-average").textContent = fmtMoney(total / state.days);
    $("summary-ticket").textContent = rows.length
      ? fmtMoney(total / rows.length)
      : "—";
    renderDelta("summary-total-delta", total, previous, reference);
    renderDelta(
      "summary-average-delta",
      total / state.days,
      reference && previous / reference.days,
      reference,
    );
    renderDelta(
      "summary-ticket-delta",
      total / rows.length,
      previous / earlier.length,
      rows.length && earlier.length ? reference : null,
    );

    const spent = total > 0;
    $("trend-card").hidden = !spent;
    $("weekday-card").hidden = !spent;
    $("pace-card").hidden = !spent && referenceTotal <= 0;
    $("change-card").hidden = !reference;
    renderCategories();
    if (spent) {
      renderColumns($("trend-chart"), trendBuckets(rows), "Spending over time");
      renderColumns(
        $("weekday-chart"),
        weekdayBuckets(rows),
        "Average spending by weekday",
      );
    }
    if (!$("pace-card").hidden) renderPace(rows, reference);
    if (reference) renderChanges(reference);
    $("charts").hidden = [...$("charts").children].every((card) => card.hidden);
  }

  function renderStatus() {
    $("status-error").hidden = state.status !== "error";
    $("status-text").textContent = state.error;
  }

  function renderExport(rows) {
    const button = $("export-btn");
    button.disabled =
      state.exporting || state.status !== "ready" || !rows.length;
    button.setAttribute("aria-busy", String(state.exporting));
    $("export-icon").hidden = state.exporting;
    $("export-spinner").hidden = !state.exporting;
  }

  function render() {
    const showData = state.loaded && state.status !== "error";
    const rows = showData ? visibleRows() : [];
    const terms = searchTerms();
    const found = terms.length
      ? rows.filter((row) => matches(row, terms))
      : rows;
    const results = $("results");
    results.hidden = state.status === "error";
    results.inert = state.loaded && state.status === "pending";
    results.setAttribute("aria-busy", String(state.status === "pending"));
    renderCount(rows);
    renderFilters();
    renderStatus();
    renderSummary(rows, showData && !terms.length);
    renderList(found, showData, terms);
    renderOthers(terms, showData);
    renderExport(rows);
  }

  function notify(message, tone = "info") {
    const region = $("toasts");
    const toast = $("toast").content.firstElementChild.cloneNode(true);
    toast.classList.toggle("error", tone === "error");
    toast.setAttribute("role", tone === "error" ? "alert" : "status");
    if (tone !== "error") toast.querySelector(".toast-icon").remove();
    toast.querySelector("p").textContent = message;

    const dismiss = () => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 150);
    };
    toast.querySelector("button").addEventListener("click", dismiss);
    region.append(toast);
    if (region.children.length > MAX_TOASTS) region.firstElementChild.remove();
    setTimeout(dismiss, TOAST_DURATION[tone]);
  }

  function payload(csv) {
    const { year, month, account, category } = state.filters;
    return {
      year,
      month,
      account,
      category: csv ? category : null,
      csv,
    };
  }

  function applyResult(result, reference) {
    state.table = result.table;
    state.days = result.days;
    state.period = result.period;
    state.comparison = reference || null;
    state.loaded = true;
    state.status = "ready";
    state.shown = PAGE_SIZE;
    for (const row of [...result.table, ...(reference?.table ?? [])]) {
      categoryNames.set(String(row.categoryId), row.Category);
    }
    const { category } = state.filters;
    if (category && !categoryNames.has(category)) {
      state.filters.category = null;
      writeFilters();
    }
  }

  function cacheKey({ year, month }, account) {
    return [year, month, account].join("|");
  }

  function cached(period, account = state.filters.account) {
    const hit = cache.get(cacheKey(period, account));
    return hit && (!hit.at || Date.now() - hit.at < CACHE_TTL) ? hit : null;
  }

  function load(period, account = state.filters.account) {
    const hit = cached(period, account);
    if (hit) return hit.result;
    const key = cacheKey(period, account);
    const entry = {
      at: 0,
      result: postExpenses({ ...payload(false), ...period, account }, (body) =>
        Array.isArray(body.table),
      ).then(
        (body) => {
          entry.at = Date.now();
          return { table: body.table, days: body.days, period };
        },
        (err) => {
          cache.delete(key);
          throw err;
        },
      ),
    };
    cache.set(key, entry);
    return entry.result;
  }

  async function search() {
    const id = ++searchId;
    const { year, month } = state.filters;
    const periods = [{ year, month }, comparison()?.period];
    if (!periods.every((period) => !period || cached(period)?.at)) {
      state.status = "pending";
      render();
    }
    try {
      const results = await Promise.all(
        periods.map((period) => period && load(period)),
      );
      if (id !== searchId) return;
      applyResult(...results);
    } catch (err) {
      if (id !== searchId) return;
      state.status = "error";
      state.error = err.message;
    }
    render();
  }

  async function loadIndex() {
    const { status, at } = state.index;
    if (
      !searchTerms().length ||
      !state.accounts.length ||
      status === "pending" ||
      status === "error" ||
      (status === "ready" && Date.now() - at < INDEX_TTL)
    )
      return;
    state.index = { ...state.index, status: "pending" };
    try {
      const results = await Promise.all(
        state.accounts.map(({ id }) => load({ year: null, month: null }, id)),
      );
      state.index = {
        status: "ready",
        rows: results
          .flatMap(({ table }) => table)
          .sort((a, b) => a.day.localeCompare(b.day)),
        error: "",
        at: Date.now(),
      };
    } catch (err) {
      state.index = { ...state.index, status: "error", error: err.message };
    }
    render();
  }

  async function exportCsv() {
    state.exporting = true;
    render();
    try {
      const { csv, filename } = await postExpenses(
        payload(true),
        (body) => typeof body.csv === "string",
      );
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), BLOB_TTL);
      notify("Exported to CSV");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      state.exporting = false;
      render();
    }
  }

  async function loadWallet() {
    state.status = "pending";
    render();
    try {
      const [accounts, categories] = await Promise.all([
        requestJson("/accounts", undefined, Array.isArray),
        requestJson("/categories", undefined, Array.isArray).catch(
          (err) => err,
        ),
      ]);
      if (!accounts.length) throw new Error("No manual accounts in Wallet");
      state.accounts = accounts;
      if (categories instanceof Error) {
        notify(categories.message, "error");
      } else {
        for (const { id, name } of categories) {
          categoryNames.set(String(id), name);
        }
      }
    } catch (err) {
      state.status = "error";
      state.error = err.message;
      render();
      return;
    }
    $("account-select").replaceChildren(
      ...state.accounts.map((a) => new Option(a.name, a.id)),
    );
    settleFilters();
    writeFilters();
    search();
    loadIndex();
  }

  function changeFilter(update, push = true) {
    Object.assign(state.filters, update);
    settleFilters();
    writeFilters(push);
    if (state.accounts.length) search();
    else render();
  }

  function populatePeriods() {
    $("period-select").append(
      new Option("All time", ""),
      ...range(MIN_YEAR, MAX_YEAR)
        .reverse()
        .map((year) => {
          const group = document.createElement("optgroup");
          group.label = String(year);
          group.append(
            new Option(periodName({ year }), year),
            ...range(1, lastMonth(year))
              .reverse()
              .map(
                (month) =>
                  new Option(periodName({ year, month }), year + "-" + month),
              ),
          );
          return group;
        }),
    );
  }

  async function init() {
    populatePeriods();

    addEventListener("popstate", () => {
      state.shownOther = PAGE_SIZE;
      changeFilter(readFilters(), false);
      loadIndex();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && navigator.onLine && localDay() !== TODAY) {
        location.reload();
      }
    });
    $("period-select").addEventListener("change", (e) => {
      const [year, month] = e.target.value.split("-").map(Number);
      changeFilter({ year: year || null, month: month || null });
    });
    $("prev-btn").addEventListener("click", () => changeFilter(adjacent(-1)));
    $("next-btn").addEventListener("click", () => changeFilter(adjacent(1)));
    $("account-select").addEventListener("change", (e) => {
      storage?.setItem(ACCOUNT_KEY, e.target.value);
      changeFilter({ account: e.target.value }, false);
    });
    $("category-select").addEventListener("change", (e) => {
      selectCategory(e.target.value);
    });
    $("compare-select").addEventListener("change", (e) => {
      changeFilter({ compare: e.target.value });
    });
    $("search-input").addEventListener("input", (e) => {
      state.filters.text = e.target.value;
      state.shown = state.shownOther = PAGE_SIZE;
      writeFilters();
      loadIndex();
      render();
    });
    $("reset-btn").addEventListener("click", () => {
      changeFilter({ ...readFilters(""), account: defaultAccount() });
      $("search-input").focus();
    });
    $("other-error")
      .querySelector("button")
      .addEventListener("click", () => {
        state.index.status = "idle";
        loadIndex();
        render();
      });
    $("other-more")
      .querySelector("button")
      .addEventListener("click", () => {
        state.shownOther += PAGE_SIZE;
        render();
      });
    $("retry-btn").addEventListener("click", () =>
      state.accounts.length ? search() : loadWallet(),
    );
    $("export-btn").addEventListener("click", exportCsv);
    $("load-more")
      .querySelector("button")
      .addEventListener("click", () => {
        state.shown += PAGE_SIZE;
        render();
      });

    loadWallet();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
