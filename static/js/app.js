(function () {
  "use strict";

  const MIN_YEAR = 2020;
  const MAX_YEAR = new Date().getFullYear();
  const CURRENT_MONTH = new Date().getMonth() + 1;
  const TODAY = localDay();
  const PAGE_SIZE = 50;
  const SKELETON_ROWS = 6;
  const MAX_TOASTS = 4;
  const TOAST_DURATION = { info: 4000, error: 8000 };
  const CACHE_TTL = 5 * 60 * 1000;
  const INDEX_TTL = 30 * 60 * 1000;
  const TOP_SLICES = 5;
  const SLICE_GAP = 0.5;
  const NICE_STEPS = [1, 2, 4, 5, 10];
  const SVG_NS = "http://www.w3.org/2000/svg";
  const DAY_MS = 864e5;

  const $ = (id) => document.getElementById(id);
  const plural = (count, word) => count + " " + word + (count === 1 ? "" : "s");
  const fmtMoney = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
  }).format;
  const fmtCompact = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format;
  const fmtShare = new Intl.NumberFormat("en", {
    style: "percent",
    maximumFractionDigits: 1,
  }).format;
  const fmtChange = new Intl.NumberFormat("en", {
    style: "currency",
    currency: "EUR",
    signDisplay: "exceptZero",
  }).format;
  const fmtChangeShare = new Intl.NumberFormat("en", {
    style: "percent",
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
  const fold = (text) =>
    text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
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
  let searchId = 0;

  function localDay() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function readFilters() {
    const query = new URLSearchParams(location.search);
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

  function writeFilters() {
    const { year, month, account, category, compare, text } = state.filters;
    const query = new URLSearchParams();
    if (year !== MAX_YEAR || month !== CURRENT_MONTH) {
      query.set("year", year || "all");
      if (year) query.set("month", month || "all");
    }
    if (account && account !== state.accounts[0]?.id)
      query.set("account", account);
    if (category) query.set("category", category);
    if (compare !== "none") query.set("compare", compare);
    if (text) query.set("q", text);
    const search = query.toString();
    history.replaceState(null, "", search ? "?" + search : location.pathname);
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    if (response.redirected) {
      location.reload();
      throw new Error("Session expired");
    }
    return response;
  }

  async function requestJson(url, options, isValid) {
    const response = await request(url, options);
    const body = (await response.json().catch(() => null)) ?? {};
    if (!response.ok || !isValid(body)) {
      throw new Error(body.error || "Something went wrong");
    }
    return body;
  }

  function postExpenses(payload) {
    return requestJson(
      "/expenses",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      (body) => Array.isArray(body.table),
    );
  }

  function getAccounts() {
    return requestJson("/accounts", undefined, Array.isArray);
  }

  async function getDownloads() {
    const response = await request("/download");
    if (!response.ok) throw new Error("Could not load downloads");
    return response.text();
  }

  function categories() {
    const seen = new Map();
    for (const row of state.table) {
      seen.set(row.categoryId, { id: row.categoryId, name: row.Category });
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function visibleRows(table = state.table) {
    const { category } = state.filters;
    return category
      ? table.filter((row) => String(row.categoryId) === category)
      : table;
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
    const name = state.accounts.find(({ id }) => id === account)?.name;
    const prefix = year
      ? year + (month ? "-" + String(month).padStart(2, "0") : "")
      : "";
    return (row) =>
      row.Account === name &&
      row.day.startsWith(prefix) &&
      (!category || String(row.categoryId) === category);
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

  function compared() {
    const base = state.comparison;
    if (!base) return null;
    const cutoff = new Date(
      periodStart(state.period) + (state.days - 1) * DAY_MS,
    );
    const first = periodStart(base.period);
    const last = first + (periodDays(base.period) - 1) * DAY_MS;
    const end =
      state.days < periodDays(state.period)
        ? Math.min(
            Date.UTC(
              base.period.year,
              base.period.month ? base.period.month - 1 : cutoff.getUTCMonth(),
              cutoff.getUTCDate(),
            ),
            last,
          )
        : last;
    const table = visibleRows(base.table);
    const name = periodName(base.period);
    return {
      period: base.period,
      name,
      label: end < last ? dayRange.formatRange(first, end) : name,
      days: (end - first) / DAY_MS + 1,
      table,
      rows: table.filter((row) => row.day <= isoDay(end)),
      ends: [isoDay(cutoff), isoDay(last)],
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

  function latest(rows, shown, terms) {
    const byDay = Map.groupBy(rows, (row) => row.day);
    const days = Map.groupBy(rows.slice(-shown).reverse(), (row) => row.day);
    return [...days].map(([day, items]) =>
      dayGroup(
        [dayLabel(day) + " ", marked(fullDay(day), terms)],
        fmtMoney(sumCost(byDay.get(day))),
        items.map((row) => expenseRow(row, terms)),
      ),
    );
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
      ...(skeleton ? [skeletonGroup()] : latest(rows, state.shown, terms)),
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
    const totals = new Map();
    for (const row of rows) {
      const entry = totals.get(row.categoryId) || {
        id: row.categoryId,
        name: row.Category,
        total: 0,
        count: 0,
      };
      entry.total += Number(row.Cost);
      entry.count += 1;
      totals.set(row.categoryId, entry);
    }
    return [...totals.values()].sort((a, b) => b.total - a.total);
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

  function trendBuckets(rows) {
    const { year, month } = state.period;
    if (year && month) {
      const name = monthShort.format(Date.UTC(year, month - 1));
      return bucketize(
        rows,
        range(1, new Date(Date.UTC(year, month, 0)).getUTCDate()),
        (row) => Number(row.day.slice(8, 10)),
        (day) => ({
          tick: dayTick(day),
          title: day + " " + name + " " + year,
        }),
      );
    }
    if (year) {
      return bucketize(
        rows,
        range(1, 12),
        (row) => Number(row.day.slice(5, 7)),
        (m) => {
          const name = monthShort.format(Date.UTC(year, m - 1));
          return { tick: name, title: name + " " + year };
        },
      );
    }
    return bucketize(
      rows,
      range(
        Number(rows[0].day.slice(0, 4)),
        Number(rows.at(-1).day.slice(0, 4)),
      ),
      (row) => Number(row.day.slice(0, 4)),
      (y) => ({ tick: String(y), title: String(y) }),
    );
  }

  function weekdayBuckets(rows) {
    return bucketize(
      rows,
      range(0, 6),
      (row) => (new Date(row.day).getUTCDay() + 6) % 7,
      (index) => {
        const monday = Date.UTC(2024, 0, 1 + index);
        return {
          tick: weekdayShort.format(monday),
          title: weekdayLong.format(monday) + "s",
        };
      },
    );
  }

  function niceMax(value) {
    const magnitude = 10 ** Math.floor(Math.log10(value));
    return NICE_STEPS.find((step) => step * magnitude >= value) * magnitude;
  }

  function frame(chart, max, ticks) {
    const [top, middle, base] = chart.querySelectorAll(".gridline span");
    top.textContent = fmtCompact(max);
    middle.textContent = fmtCompact(max / 2);
    base.textContent = fmtCompact(0);
    chart.style.setProperty("--count", ticks.length);
    chart.querySelector(".columns-x").replaceChildren(
      ...ticks.map((text) => {
        const tick = document.createElement("li");
        tick.textContent = text;
        return tick;
      }),
    );
  }

  function hoverable(item, show, hide) {
    item.tabIndex = 0;
    item.addEventListener("pointerenter", show);
    item.addEventListener("focus", show);
    item.addEventListener("pointerleave", hide);
    item.addEventListener("blur", hide);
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
    const max = niceMax(Math.max(...buckets.map((bucket) => bucket.total)));
    frame(
      chart,
      max,
      buckets.map((bucket) => bucket.tick),
    );

    const plot = chart.querySelector(".columns-plot");
    const tooltip = plot.querySelector(".tooltip");
    const [value, caption] = tooltip.children;
    const columns = plot.querySelector("ol");
    const hide = () => {
      tooltip.hidden = true;
    };
    columns.setAttribute("aria-label", label);
    columns.replaceChildren(
      ...buckets.map((bucket) => {
        const item = document.createElement("li");
        const bar = document.createElement("span");
        const height = (bucket.total / max) * 100;
        const detail = bucket.title + " · " + plural(bucket.count, "expense");
        bar.style.height = bucket.total > 0 ? "max(" + height + "%, 2px)" : "0";
        item.setAttribute("aria-label", fmtMoney(bucket.total) + ", " + detail);
        item.append(bar);
        const show = () => {
          value.textContent = fmtMoney(bucket.total);
          caption.textContent = detail;
          placeTooltip(
            tooltip,
            plot,
            item.offsetLeft + item.offsetWidth / 2,
            height,
          );
        };
        hoverable(item, show, hide);
        return item;
      }),
    );
    container.replaceChildren(chart);
  }

  function renderPace(rows, reference) {
    const chart = $("line-chart").content.firstElementChild.cloneNode(true);
    const { year, month } = state.period;
    const size = month ? 1 : 31;
    const slots = month ? 31 : 372;
    const slotOf = (day) =>
      (month ? 0 : (Number(day.slice(5, 7)) - 1) * 31) +
      Number(day.slice(8, 10));
    const position = (slot) => ((slot - 0.5) / slots) * 100;
    const dayName = (slot, period) => {
      const m = period.month || Math.ceil(slot / 31);
      const day = Math.min(
        slot - (month ? 0 : (m - 1) * 31),
        periodDays({ year: period.year, month: m }),
      );
      return day + " " + periodName({ year: period.year, month: m });
    };
    const series = [
      [state.period, rows],
      [reference.period, reference.table],
    ].map(([period, table], i) => {
      const totals = new Array(slots + 1).fill(0);
      for (const row of table) totals[slotOf(row.day)] += Number(row.Cost);
      for (let slot = 1; slot <= slots; slot++)
        totals[slot] += totals[slot - 1];
      return { period, totals, end: slotOf(reference.ends[i]) };
    });
    const max = niceMax(Math.max(...series.map(({ totals }) => totals[slots])));
    const height = (value) => (value / max) * 100;
    frame(
      chart,
      max,
      range(1, slots / size).map((bucket) =>
        month ? dayTick(bucket) : monthShort.format(Date.UTC(year, bucket - 1)),
      ),
    );
    $("pace-current").textContent = periodName(state.period);
    $("pace-reference").textContent = reference.name;

    [...chart.querySelectorAll("polyline")].reverse().forEach((line, i) => {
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
    const hide = () => {
      tooltip.hidden = true;
      crosshair.hidden = true;
    };
    const columns = plot.querySelector("ol");
    columns.setAttribute("aria-label", "Cumulative spending");
    columns.replaceChildren(
      ...range(1, slots / size).map((bucket) => {
        const last = bucket * size;
        const slot = now > last - size && now < last ? now : last;
        const points = series.map(({ period, totals, end }) => {
          const at = Math.min(slot, end);
          return { value: totals[at], name: dayName(at, period) };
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
        hoverable(item, show, hide);
        return item;
      }),
    );
    $("pace-chart").replaceChildren(chart);
  }

  function renderChanges(rows, reference) {
    const now = new Map(categoryTotals(rows).map((cat) => [cat.id, cat]));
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
    const max = Math.abs(changes[0].change);
    $("change-card").hidden = changes.length < 2;
    $("change-caption").textContent = "vs " + reference.label;
    $("change-bars").replaceChildren(
      ...changes.map(({ id, name, total, previous, change }) => {
        const item = $("bar-row").content.firstElementChild.cloneNode(true);
        const bar = item.querySelector(".bar");
        const width = max ? (Math.abs(change) / max) * 50 : 0;
        item.title =
          name + ": " + fmtMoney(total) + " vs " + fmtMoney(previous);
        nameCategory(item, { id, name }).disabled = !now.has(id);
        bar.hidden = !change;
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
    writeFilters();
    render();
  }

  function nameCategory(item, { id, name }) {
    const button = item.querySelector(".bar-name button");
    button.textContent = name;
    button.addEventListener("click", () => {
      selectCategory(String(id));
      $("category-select").focus();
    });
    return button;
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

  function renderCategories(categories, total) {
    const rest = categories.slice(TOP_SLICES);
    const slices = categories
      .slice(0, TOP_SLICES)
      .map((cat, i) => ({ ...cat, series: i + 1 }));
    if (rest.length) {
      slices.push({
        name: "Other",
        total: rest.reduce((sum, cat) => sum + cat.total, 0),
        series: 0,
      });
    }
    const sliceOf = new Map(
      categories.map((cat, i) => [cat, Math.min(i, TOP_SLICES)]),
    );

    let offset = 0;
    const circles = slices.map((slice, i) => {
      const length = (slice.total / total) * 100;
      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "50");
      circle.setAttribute("cy", "50");
      circle.setAttribute("r", "40");
      circle.setAttribute("pathLength", "100");
      circle.setAttribute(
        "stroke-dasharray",
        Math.max(length - SLICE_GAP, 0) + " 100",
      );
      circle.setAttribute("stroke-dashoffset", String(-offset));
      circle.style.stroke = seriesColor(slice.series);
      circle.addEventListener("pointerenter", () => highlight(i));
      circle.addEventListener("pointerleave", () => highlight(null));
      if (slice.series) {
        circle.style.cursor = "pointer";
        circle.addEventListener("click", () =>
          selectCategory(String(slice.id)),
        );
      }
      offset += length;
      return circle;
    });

    function highlight(index) {
      const slice = slices[index];
      circles.forEach((circle, i) =>
        circle.classList.toggle("dim", Boolean(slice) && i !== index),
      );
      $("donut-value").textContent = fmtMoney(slice ? slice.total : total);
      $("donut-label").textContent = slice ? slice.name : "Total";
      $("donut-share").textContent = slice ? fmtShare(slice.total / total) : "";
    }

    const hover = (cat) => highlight(cat ? sliceOf.get(cat) : null);
    $("donut-slices").replaceChildren(...circles);
    highlight(null);

    $("spending-bars").replaceChildren(
      ...categories.map((cat) => {
        const item = barRow(
          cat,
          cat.total,
          categories[0].total,
          fmtMoney(cat.total) + " · " + fmtShare(cat.total / total),
          hover,
        );
        const swatch = item.querySelector(".swatch");
        swatch.hidden = false;
        swatch.style.backgroundColor = seriesColor(
          slices[sliceOf.get(cat)].series,
        );
        return item;
      }),
    );

    const byCount = categories.toSorted((a, b) => b.count - a.count);
    $("count-bars").replaceChildren(
      ...byCount.map((cat) =>
        barRow(cat, cat.count, byCount[0].count, String(cat.count), hover),
      ),
    );
  }

  function renderSummary(rows, showData) {
    const total = sumCost(rows);
    const ready = showData && rows.length > 0;
    $("summary").hidden = !ready;
    $("charts").hidden = !ready || total <= 0;
    if (!ready) return;

    const reference = compared();
    const previous = reference ? sumCost(reference.rows) : 0;
    $("summary-total").textContent = fmtMoney(total);
    $("summary-average").textContent = fmtMoney(total / state.days);
    $("summary-ticket").textContent = fmtMoney(total / rows.length);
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
      reference && previous / (reference.rows.length || 1),
      reference,
    );
    if ($("charts").hidden) return;

    const categories = categoryTotals(rows);
    const split = categories.length > 1;
    $("category-card").hidden = !split;
    $("count-card").hidden = !split;
    if (split) renderCategories(categories, total);
    renderColumns($("trend-chart"), trendBuckets(rows), "Spending over time");
    $("pace-card").hidden = !reference;
    $("change-card").hidden = !reference;
    if (reference) {
      renderPace(rows, reference);
      renderChanges(rows, reference);
    }
    renderColumns(
      $("weekday-chart"),
      weekdayBuckets(rows),
      "Spending by weekday",
    );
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

  function renderDownloads(html) {
    $("downloads-loading").hidden = true;
    const hasFiles = Boolean(html && html.trim());
    $("downloads-list").innerHTML = hasFiles ? html : "";
    $("downloads-list").hidden = !hasFiles;
    $("downloads-empty").hidden = hasFiles;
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
    const { category } = state.filters;
    if (category && !categories().some((cat) => String(cat.id) === category)) {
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
      result: postExpenses({ ...payload(false), ...period, account }).then(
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
      const result = await postExpenses(payload(true));
      if (!result.table.length) throw new Error("No expenses to export");
      renderDownloads(await getDownloads());
      notify("Exported to CSV");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      state.exporting = false;
      render();
    }
  }

  async function loadAccounts() {
    state.status = "pending";
    render();
    try {
      const accounts = await getAccounts();
      if (!accounts.length) throw new Error("No manual accounts in Wallet");
      state.accounts = accounts;
    } catch (err) {
      state.status = "error";
      state.error = err.message;
      render();
      return;
    }
    $("account-select").replaceChildren(
      ...state.accounts.map((a) => new Option(a.name, a.id)),
    );
    if (!state.accounts.some((a) => a.id === state.filters.account)) {
      state.filters.account = state.accounts[0].id;
    }
    writeFilters();
    search();
    loadIndex();
  }

  function changeFilter(update) {
    Object.assign(state.filters, update);
    writeFilters();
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
      changeFilter({ account: e.target.value });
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
      history.replaceState(null, "", location.pathname);
      changeFilter({
        ...readFilters(),
        account: state.accounts[0]?.id ?? null,
      });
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
      state.accounts.length ? search() : loadAccounts(),
    );
    $("export-btn").addEventListener("click", exportCsv);
    $("load-more")
      .querySelector("button")
      .addEventListener("click", () => {
        state.shown += PAGE_SIZE;
        render();
      });

    loadAccounts();

    getDownloads()
      .then(renderDownloads)
      .catch((err) => {
        renderDownloads("");
        notify(err.message, "error");
      });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
