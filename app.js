"use strict";

const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
let DATA = null;
let selected = null;
let detailMonths = 1;
let compareMonths = 3;

// ---------- 工具 ----------
const fmtPx = (v) => v == null ? "—" : v.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (v) => v == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(2) + "%";
const fmtChg = (v) => v == null ? "—" : (v > 0 ? "▲" : v < 0 ? "▼" : "") + Math.abs(v).toFixed(2);
const dir = (v) => v == null || Math.abs(v) < 1e-9 ? "flat" : v > 0 ? "up" : "down";
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const shortDate = (d) => d.slice(5).replace("-", "/");

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

function movingAvg(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// 取最後一個交易日往前 N 個月的起點 index
function rangeStart(history, months) {
  if (!history.length) return 0;
  const last = new Date(history[history.length - 1].date + "T00:00:00");
  const cut = new Date(last);
  cut.setMonth(cut.getMonth() - months);
  const cutStr = cut.toISOString().slice(0, 10);
  const i = history.findIndex((r) => r.date > cutStr);
  return i < 0 ? 0 : i;
}

function lastChange(h) {
  if (!h.length) return { price: null, chg: null, pct: null };
  const last = h[h.length - 1];
  const prev = h.length > 1 ? h[h.length - 2] : null;
  if (!prev) return { price: last.close, chg: null, pct: null };
  const chg = last.close - prev.close;
  return { price: last.close, chg, pct: chg / prev.close * 100 };
}

// ---------- 迷你走勢 ----------
function sparkline(values, cls) {
  const W = 88, H = 32, P = 2;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "spark", "aria-hidden": "true" });
  if (values.length < 2) return svg;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [
    P + (i / (values.length - 1)) * (W - 2 * P),
    P + (1 - (v - min) / span) * (H - 2 * P),
  ]);
  el("path", {
    d: "M" + pts.map((p) => p[0].toFixed(1) + "," + p[1].toFixed(1)).join("L"),
    fill: "none", stroke: cssVar("--" + cls), "stroke-width": 1.6,
    "stroke-linejoin": "round", "stroke-linecap": "round",
  }, svg);
  return svg;
}

// ---------- 通用折線圖 ----------
// opts: { dates, series:[{values, color, width}], yFmt, onHover(i|null) }
function lineChart(container, opts) {
  container.innerHTML = "";
  const W = 340, H = 220, L = 6, R = 46, T = 10, B = 22;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" }, container);
  const n = opts.dates.length;
  const all = opts.series.flatMap((s) => s.values.filter((v) => v != null));
  if (n < 2 || !all.length) {
    const t = el("text", { x: W / 2, y: H / 2, "text-anchor": "middle", class: "empty" }, svg);
    t.textContent = "資料不足";
    return;
  }
  let min = Math.min(...all), max = Math.max(...all);
  const pad = (max - min) * 0.08 || Math.abs(max) * 0.02 || 1;
  min -= pad; max += pad;
  const x = (i) => L + (i / (n - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - min) / (max - min)) * (H - T - B);

  // 橫向格線 + 右側刻度
  for (let k = 0; k <= 4; k++) {
    const v = min + (max - min) * (k / 4);
    el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }, svg);
    const t = el("text", { x: W - R + 4, y: y(v) + 3 }, svg);
    t.textContent = opts.yFmt(v);
  }
  // 日期刻度
  const ticks = 4;
  for (let k = 0; k <= ticks; k++) {
    const i = Math.round((n - 1) * k / ticks);
    const t = el("text", {
      x: x(i), y: H - 6,
      "text-anchor": k === 0 ? "start" : k === ticks ? "end" : "middle",
    }, svg);
    t.textContent = shortDate(opts.dates[i]);
  }
  // 線
  for (const s of opts.series) {
    let d = "", pen = false;
    s.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1);
      pen = true;
    });
    el("path", {
      d, fill: "none", stroke: s.color, "stroke-width": s.width || 1.5,
      "stroke-linejoin": "round", "stroke-linecap": "round",
    }, svg);
  }
  // 觸控／滑鼠查看數值
  const cross = el("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" }, svg);
  const dots = opts.series.map((s) => el("circle", { r: 3, fill: s.color, visibility: "hidden" }, svg));
  const hit = el("rect", { x: L, y: 0, width: W - L - R, height: H, fill: "transparent" }, svg);
  const show = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - box.left) / box.width * W;
    const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / (W - L - R) * (n - 1))));
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i));
    cross.setAttribute("visibility", "visible");
    opts.series.forEach((s, k) => {
      const v = s.values[i];
      if (v == null) { dots[k].setAttribute("visibility", "hidden"); return; }
      dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", y(v));
      dots[k].setAttribute("visibility", "visible");
    });
    opts.onHover(i);
  };
  const hide = () => {
    cross.setAttribute("visibility", "hidden");
    dots.forEach((d) => d.setAttribute("visibility", "hidden"));
    opts.onHover(null);
  };
  hit.addEventListener("pointermove", show);
  hit.addEventListener("pointerdown", show);
  hit.addEventListener("touchmove", show, { passive: true });
  hit.addEventListener("pointerleave", hide);
  opts.onHover(null);
}

// ---------- 自選清單 ----------
function renderList() {
  const ul = $("#list");
  ul.innerHTML = "";
  for (const s of DATA.stocks) {
    const h = s.history;
    const { price, chg, pct } = lastChange(h);
    const cls = dir(chg);
    const last30 = h.slice(-30).map((r) => r.close);
    const sparkCls = last30.length > 1 ? dir(last30[last30.length - 1] - last30[0]) : "flat";

    const li = document.createElement("li");
    li.className = "row" + (selected === s.code ? " sel" : "");
    li.tabIndex = 0;
    li.innerHTML = `
      <div>
        <div class="nm"></div>
        <div class="cd"><span>${s.code}</span><span class="badge ${s.market === "TPEX" ? "otc" : ""}">${s.market_label}</span></div>
      </div>
      <div class="sp"></div>
      <div class="r">
        <div class="px ${cls}">${fmtPx(price)}</div>
        <div class="chg ${cls}">${fmtChg(chg)}</div>
        <div class="chg ${cls}">${fmtPct(pct)}</div>
      </div>`;
    li.querySelector(".nm").textContent = s.name;
    li.querySelector(".sp").appendChild(sparkline(last30, sparkCls));
    const open = () => selectStock(s.code, true);
    li.addEventListener("click", open);
    li.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    ul.appendChild(li);
  }
}

// ---------- 個股詳細 ----------
function selectStock(code, scroll) {
  selected = code;
  renderList();
  renderDetail();
  $("#detail").hidden = false;
  if (scroll) $("#detail").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderDetail() {
  const s = DATA.stocks.find((x) => x.code === selected);
  if (!s) return;
  const h = s.history;
  const { price, chg, pct } = lastChange(h);
  const cls = dir(chg);
  $("#d-name").textContent = s.name;
  $("#d-sub").textContent = `${s.code}・${s.market_label}${h.length ? "・" + h[h.length - 1].date : ""}`;
  $("#d-price").textContent = fmtPx(price);
  $("#d-price").className = "detail-price " + cls;
  $("#d-chg").textContent = `${fmtChg(chg)}　${fmtPct(pct)}`;
  $("#d-chg").className = "detail-chg " + cls;

  const closes = h.map((r) => r.close);
  const ma5 = movingAvg(closes, 5), ma20 = movingAvg(closes, 20);
  const st = rangeStart(h, detailMonths);
  const rows = h.slice(st);
  const readout = $("#d-readout");

  lineChart($("#d-chart"), {
    dates: rows.map((r) => r.date),
    series: [
      { values: ma20.slice(st), color: cssVar("--c-ma20"), width: 1.3 },
      { values: ma5.slice(st), color: cssVar("--c-ma5"), width: 1.3 },
      { values: closes.slice(st), color: cssVar("--c-close"), width: 2 },
    ],
    yFmt: (v) => v >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(v >= 100 ? 0 : 2),
    onHover: (i) => {
      const k = i == null ? rows.length - 1 : i;
      const r = rows[k];
      if (!r) { readout.textContent = ""; return; }
      const gi = st + k;
      const vol = r.volume == null ? "—" : Math.round(r.volume / 1000).toLocaleString() + " 張";
      readout.innerHTML =
        `<span><b>${r.date}</b></span>` +
        `<span>開 <b>${fmtPx(r.open)}</b></span><span>高 <b>${fmtPx(r.high)}</b></span>` +
        `<span>低 <b>${fmtPx(r.low)}</b></span><span>收 <b>${fmtPx(r.close)}</b></span>` +
        `<span>量 <b>${vol}</b></span>` +
        `<span>MA5 <b>${fmtPx(ma5[gi])}</b></span><span>MA20 <b>${fmtPx(ma20[gi])}</b></span>`;
    },
  });
}

// ---------- 0050 vs 006208 疊圖 ----------
function renderCompare() {
  const codes = DATA.compare || [];
  const list = codes.map((c) => DATA.stocks.find((s) => s.code === c)).filter(Boolean);
  if (list.length < 2) { $("#compare").hidden = true; return; }
  const [A, B] = list;
  $("#c-title").textContent = `${A.code} vs ${B.code} 漲幅比較`;
  $("#c-legend").innerHTML =
    `<span><i class="ln a"></i>${A.name}（${A.code}）</span><span><i class="ln b"></i>${B.name}（${B.code}）</span>`;

  // 只取兩檔都有資料的日期，避免錯位
  const mapB = new Map(B.history.map((r) => [r.date, r.close]));
  const common = A.history.filter((r) => mapB.has(r.date)).map((r) => ({ date: r.date, a: r.close, b: mapB.get(r.date) }));
  const rows = common.slice(rangeStart(common, compareMonths));
  const a0 = rows.length ? rows[0].a : 1, b0 = rows.length ? rows[0].b : 1;
  const va = rows.map((r) => r.a / a0 * 100), vb = rows.map((r) => r.b / b0 * 100);
  const readout = $("#c-readout");

  lineChart($("#c-chart"), {
    dates: rows.map((r) => r.date),
    series: [
      { values: va, color: cssVar("--c-a"), width: 2 },
      { values: vb, color: cssVar("--c-b"), width: 2 },
    ],
    yFmt: (v) => v.toFixed(0) + "%",
    onHover: (i) => {
      const k = i == null ? rows.length - 1 : i;
      if (!rows[k]) { readout.textContent = ""; return; }
      const pa = va[k] - 100, pb = vb[k] - 100;
      readout.innerHTML =
        `<span><b>${rows[k].date}</b>（起點 ${rows[0].date}）</span>` +
        `<span>${A.code} <b class="${dir(pa)}">${fmtPct(pa)}</b></span>` +
        `<span>${B.code} <b class="${dir(pb)}">${fmtPct(pb)}</b></span>`;
    },
  });
}

// ---------- 其他 ----------
function renderMeta() {
  const u = DATA.updated_at ? new Date(DATA.updated_at) : null;
  const txt = u
    ? u.toLocaleString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    : "尚無資料";
  $("#updated").textContent = "資料更新時間：" + txt;

  const box = $("#errors");
  const errs = DATA.errors || [];
  if (errs.length) {
    box.hidden = false;
    box.innerHTML = "<b>最近一次有部分資料抓取失敗（已保留舊資料）：</b><br>" +
      errs.map((e) => `${e.code}：${e.message.replace(/</g, "&lt;").slice(0, 160)}`).join("<br>");
  } else box.hidden = true;
}

function bindTabs(sel, onPick) {
  $(sel).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $(sel).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    onPick(Number(b.dataset.m));
  });
}

function renderAll() {
  renderMeta();
  renderList();
  if (selected) renderDetail();
  renderCompare();
}

bindTabs("#d-tabs", (m) => { detailMonths = m; renderDetail(); });
bindTabs("#c-tabs", (m) => { compareMonths = m; renderCompare(); });
// 深色／淺色切換時重畫（線條顏色取自 CSS 變數）
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => DATA && renderAll());

fetch("data/stocks.json?t=" + Date.now(), { cache: "no-store" })
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then((j) => {
    DATA = j;
    renderAll();
  })
  .catch((e) => {
    $("#updated").textContent = "資料讀取失敗";
    $("#list").innerHTML = `<li class="row" style="cursor:default">尚未產生資料，請先執行一次 GitHub Actions。（${e.message}）</li>`;
  });
