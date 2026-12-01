(function () {
  "use strict";

  const MIN_YEAR = 2020;
  const MAX_YEAR = new Date().getFullYear();
  const CURRENT_MONTH = new Date().getMonth() + 1;
  const PAGE_SIZE = 50;
  const SKELETON_ROWS = 6;
  const MAX_TOASTS = 4;
  const TOAST_DURATION = { info: 4000, error: 8000 };
  const CACHE_TTL = 5 * 60 * 1000;
  const TOP_SLICES = 5;
  const SLICE_GAP = 0.5;
  const NICE_STEPS = [1, 2, 4, 5, 10];
  const SVG_NS = "http://www.w3.org/2000/svg";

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
  const seriesColor = (series) => "var(--series-" + series + ")";
  const range = (from, to) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const lastMonth = (year) => (year === MAX_YEAR ? CURRENT_MONTH : 12);

  const state = {
    filters: readFilters(),
    accounts: [],
    table: [],
    days: 1,
    period: { year: null, month: null },
    loaded: false,
    shown: PAGE_SIZE,
    status: "pending",
    error: "",
    exporting: false,
  };
  const cache = new Map();
  let searchId = 0;
  let searchController = null;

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
    };
  }

  function writeFilters() {
    const { year, month, account, category } = state.filters;
    const query = new URLSearchParams();
    if (year !== MAX_YEAR) query.set("year", year || "all");
    if (year && month !== CURRENT_MONTH) query.set("month", month || "all");
    if (account && account !== state.accounts[0]?.id)
      query.set("account", account);
    if (category) query.set("category", category);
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

  function postExpenses(payload, signal) {
    return requestJson(
      "/expenses",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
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

  function visibleRows() {
    const { category } = state.filters;
    return category
      ? state.table.filter((row) => String(row.categoryId) === category)
      : state.table;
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
    $("year-select").value = year || "";
    const monthSelect = $("month-select");
    for (const option of monthSelect.options) {
      option.disabled = Number(option.value) > lastMonth(year);
    }
    monthSelect.value = month || "";
    monthSelect.disabled = !year;
    $("account-select").value = account || "";

    const options = categories();
    const select = $("category-select");
    select.replaceChildren(
      new Option("All categories", ""),
      ...options.map((cat) => new Option(cat.name, cat.id)),
    );
    select.value = category || "";
    select.disabled = state.status !== "ready" || !options.length;
  }

  function expenseRow(row) {
    const item = $("expense-row").content.cloneNode(true);
    item.querySelector(".row-title").textContent =
      row.Description || row.Category;
    item.querySelector(".row-meta").textContent = [
      row.Date,
      row.Category,
      row.Account,
    ].join(" · ");
    const badge = item.querySelector(".badge");
    badge.hidden = row.Currency === "EUR";
    badge.textContent = row.Currency.replace(" > ", " → ");
    item.querySelector(".amount").textContent = fmtMoney(Number(row.Cost));
    return item;
  }

  function renderList(rows, showData) {
    const list = $("expense-list");
    const skeleton = !state.loaded && state.status === "pending";
    list.replaceChildren(
      ...(skeleton
        ? Array.from({ length: SKELETON_ROWS }, () =>
            $("skeleton-row").content.cloneNode(true),
          )
        : rows.slice(-state.shown).reverse().map(expenseRow)),
    );
    list.hidden = !skeleton && !rows.length;
    $("status-empty").hidden = !showData || rows.length > 0;
    $("load-more").hidden = !showData || rows.length <= state.shown;
  }

  function categoryTotals(rows) {
    const totals = new Map();
    for (const row of rows) {
      const entry = totals.get(row.categoryId) || {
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
          tick: day === 1 || day % 5 === 0 ? String(day) : "",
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

  function renderColumns(container, buckets, label) {
    const chart = $("column-chart").content.firstElementChild.cloneNode(true);
    const max = niceMax(Math.max(...buckets.map((bucket) => bucket.total)));
    const [top, middle, base] = chart.querySelectorAll(".gridline span");
    top.textContent = fmtCompact(max);
    middle.textContent = fmtCompact(max / 2);
    base.textContent = fmtCompact(0);
    chart.style.setProperty("--count", buckets.length);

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
        item.tabIndex = 0;
        item.setAttribute("aria-label", fmtMoney(bucket.total) + ", " + detail);
        item.append(bar);
        const show = () => {
          value.textContent = fmtMoney(bucket.total);
          caption.textContent = detail;
          tooltip.hidden = false;
          const half = tooltip.offsetWidth / 2;
          const center = item.offsetLeft + item.offsetWidth / 2;
          tooltip.style.left =
            Math.min(Math.max(center, half), plot.clientWidth - half) + "px";
          tooltip.style.bottom = "calc(" + height + "% + 0.5rem)";
        };
        item.addEventListener("pointerenter", show);
        item.addEventListener("focus", show);
        item.addEventListener("pointerleave", hide);
        item.addEventListener("blur", hide);
        return item;
      }),
    );
    chart.querySelector(".columns-x").replaceChildren(
      ...buckets.map((bucket) => {
        const tick = document.createElement("li");
        tick.textContent = bucket.tick;
        return tick;
      }),
    );
    container.replaceChildren(chart);
  }

  function barRow(category, value, max, text, onHover) {
    const item = $("bar-row").content.firstElementChild.cloneNode(true);
    item.title =
      category.name +
      ": " +
      fmtMoney(category.total) +
      " · " +
      plural(category.count, "expense");
    item.querySelector(".bar-name > :last-child").textContent = category.name;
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
      .map((cat, i) => ({ name: cat.name, total: cat.total, series: i + 1 }));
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
    const total = rows.reduce((sum, row) => sum + Number(row.Cost), 0);
    const ready = showData && rows.length > 0;
    $("summary").hidden = !ready;
    $("charts").hidden = !ready || total <= 0;
    if (!ready) return;

    $("summary-total").textContent = fmtMoney(total);
    $("summary-average").textContent = fmtMoney(total / state.days);
    $("summary-ticket").textContent = fmtMoney(total / rows.length);
    if ($("charts").hidden) return;

    const categories = categoryTotals(rows);
    const split = categories.length > 1;
    $("category-card").hidden = !split;
    $("count-card").hidden = !split;
    if (split) renderCategories(categories, total);
    renderColumns($("trend-chart"), trendBuckets(rows), "Spending over time");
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
    const results = $("results");
    results.hidden = state.status === "error";
    results.inert = state.loaded && state.status === "pending";
    results.setAttribute("aria-busy", String(state.status === "pending"));
    renderCount(rows);
    renderFilters();
    renderStatus();
    renderSummary(rows, showData);
    renderList(rows, showData);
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

  function applyResult(result) {
    state.table = result.table;
    state.days = result.days;
    state.period = result.period;
    state.loaded = true;
    state.status = "ready";
    state.shown = PAGE_SIZE;
    const { category } = state.filters;
    if (category && !categories().some((cat) => String(cat.id) === category)) {
      state.filters.category = null;
      writeFilters();
    }
  }

  async function search() {
    const id = ++searchId;
    searchController?.abort();
    const { year, month, account } = state.filters;
    const key = [year, month, account].join("|");
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_TTL) {
      applyResult(cached);
      render();
      return;
    }

    searchController = new AbortController();
    state.status = "pending";
    render();
    try {
      const body = await postExpenses(payload(false), searchController.signal);
      if (id !== searchId) return;
      const result = {
        table: body.table,
        days: body.days,
        period: { year, month },
        at: Date.now(),
      };
      cache.set(key, result);
      applyResult(result);
    } catch (err) {
      if (err.name === "AbortError" || id !== searchId) return;
      state.status = "error";
      state.error = err.message;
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
  }

  function changeFilter(update) {
    Object.assign(state.filters, update);
    writeFilters();
    if (state.accounts.length) search();
  }

  function populateYears() {
    const select = $("year-select");
    for (let y = MIN_YEAR; y <= MAX_YEAR; y++) select.append(new Option(y, y));
  }

  async function init() {
    populateYears();

    $("year-select").addEventListener("change", (e) => {
      const year = parseInt(e.target.value, 10) || null;
      const { month } = state.filters;
      changeFilter({
        year,
        month: year && month ? Math.min(month, lastMonth(year)) : null,
      });
    });
    $("month-select").addEventListener("change", (e) => {
      changeFilter({ month: parseInt(e.target.value, 10) || null });
    });
    $("account-select").addEventListener("change", (e) => {
      changeFilter({ account: e.target.value });
    });
    $("category-select").addEventListener("change", (e) => {
      state.filters.category = e.target.value || null;
      state.shown = PAGE_SIZE;
      writeFilters();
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
