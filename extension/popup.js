"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const tm = t => t ? new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
const yn = (ok, yes, no) => `<span class="${ok ? "y" : "n"}">${ok ? "✔ " + yes : "✘ " + no}</span>`;
let tabInfo = null;   // result of pinging the open claude.ai tabs

// Ask every open claude.ai tab whether the content script answers. A tab that does not answer has no script in it.
async function probeTabs() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://claude.ai/*" }); } catch (e) { return { error: e.message, tabs: [] }; }
  const out = [];
  for (const t of tabs) {
    let diag = null, err = "";
    try {
      diag = (await Promise.race([chrome.tabs.sendMessage(t.id, { type: "ping" }), new Promise((_, rej) => setTimeout(() => rej(new Error("超时")), 2500))]) || {}).diag || null;
    } catch (e) { err = e.message; }
    let path = "", hash = ""; try { const u = new URL(t.url); path = u.pathname; hash = u.hash; } catch (e) { /* ignore */ }
    out.push({ id: t.id, path, hash, route: window.CUP_route(path, hash), injected: !!diag, err, diag });
  }
  return { tabs: out };
}

const DOW = "日一二三四五六";
const EN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// Date + time only, e.g. "Monday, 12:00 AM": from the parsed reset when there is one, else the page text without its "Resets" / "重置时间" prefix.
const resetText = w => w.resetAt ? `${EN_DAYS[w.resetAt.dow]}, ${w.resetAt.hh % 12 || 12}:${String(w.resetAt.mm).padStart(2, "0")} ${w.resetAt.hh < 12 ? "AM" : "PM"}`
  : w.reset ? esc(String(w.reset).replace(/^\s*resets?\s*(?:at|on)?\s*/i, "").replace(/^重置时间[:：]?\s*/, "")) : "—";

// ---- The planner's small window, drawn from the extension's own reading (no manual input: the number always comes from claude.ai).
const fmt = x => { x = Math.round(x * 10) / 10; return Number.isInteger(x) ? String(x) : x.toFixed(1); };
const r6 = x => Math.round(x * 1e6) / 1e6, wholeDown = x => Math.floor(r6(x)), wholeUp = x => Math.ceil(r6(x));
const COLORS = ["var(--ok)", "var(--warn)", "var(--bad)"];
// Level texts follow the badge colour rule (green <= 50% of today's budget used, yellow 51-70%, red >= 71%); "已超" is only for really being over.
const PILLS = ["宽松，放心用", "用了一半多", "快到今日线了"], PILL_OVER = "已超计划";
const ADV_TITLES = ["很宽松", "用得不少", "快用完了"], ADV_OVER = "已达上限";
const ROUTES = [["策划 / 头脑风暴", "ChatGPT", "适合开放式讨论。", "https://chatgpt.com"], ["文档整理 / 长文总结", "Gemini", "处理大段资料很合适。", "https://gemini.google.com"], ["其他轻量问题", "备用 Claude 账号", "免费号，轻量问题够用。", "https://claude.ai"]];
let lastPlan = null;

function drawPlan(w, v) {
  const hasNum = typeof w.used === "number";
  const wkd = $("wkd");
  if (!hasNum) {
    lastPlan = null;
    $("gt").textContent = "今天还能用"; $("left").textContent = "—"; $("left").style.color = ""; $("wkused").textContent = "";
    $("arc").setAttribute("stroke-dasharray", "0 100"); $("pill").hidden = true; $("bonus").hidden = true;
    $("msg").textContent = "还没有读数。请在 claude.ai 打开 设置 → 用量。";
    $("advice").hidden = true; $("advbox").hidden = true; $("wkbar").innerHTML = ""; $("wkl").textContent = ""; $("cols").innerHTML = "";
    return;
  }
  const p = lastPlan = self.CUP_budget.plan(w.used, w.resetAt || v.lastResetAt, Date.now()), lv = p.level;
  $("advice").hidden = false;
  $("gt").textContent = p.left >= 0 ? "今天还能用" : "今天已超";
  $("left").textContent = `${p.left >= 0 ? wholeDown(p.left) : wholeUp(-p.left)}%`; $("left").style.color = COLORS[lv];
  $("wkused").textContent = `本周已用 ${fmt(p.used)}%`;
  const arc = $("arc"); arc.setAttribute("stroke-dasharray", `${(p.cum > 0 ? Math.min(1, p.used / p.cum) : 1) * 100} 100`); arc.setAttribute("stroke", COLORS[lv]);
  const pill = $("pill"); pill.hidden = false; pill.textContent = p.over ? PILL_OVER : PILLS[lv]; pill.style.background = COLORS[lv];
  pill.title = `每天计划 ${p.daily}%，到今天累计 ${p.cum}%`;
  const bn = $("bonus"); bn.hidden = !(p.idx === 6 && p.bonus > 0); bn.textContent = bn.hidden ? "" : `恭喜你坚持到最后一天！奖励 ${p.bonus}% 额度。`;
  const runOut = p.runOut ? new Date(p.runOut).toLocaleString("zh-CN", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
  $("msg").textContent = `到今天累计额度 ${p.cum}%，已用 ${fmt(p.used)}%，` + (p.over ? `已超出 ${wholeUp(-p.left)}%，超出的部分会占用之后几天的额度。` : `还剩 ${wholeDown(p.left)}%。`) +
    (runOut ? ` 按现在的速度，大约 ${runOut} 用完。` : " 按现在的速度，可以撑到重置。");

  // advice panel (opened by the button)
  $("mt").textContent = p.over ? ADV_OVER : ADV_TITLES[lv];
  $("mb").textContent = (p.left >= 0 ? `到今天累计额度还剩 ${wholeDown(p.left)}%。` : `已经超出计划 ${wholeUp(-p.left)}%，超出的部分会占用之后几天的额度。`) + " 主号留给需要长期记忆的任务，其余这样分流：";
  $("routes").innerHTML = ROUTES.map(x => `<div class="route"><b>${x[0]} → ${x[1]}</b><p>${x[2]}</p><a href="${x[3]}" target="_blank" rel="noopener">打开网页</a></div>`).join("");

  // week card: progress bar with day dividers, then one column per day
  const wk = $("wkbar"); wk.innerHTML = "";
  const ahead = p.used - p.pace, mk = (cls, pct) => { const m = document.createElement("div"); m.className = cls; m.style.left = pct + "%"; return m; };
  const u = document.createElement("div"); u.className = "u"; u.style.cssText = `width:${Math.min(100, p.used)}%;background:${COLORS[ahead > 5 ? 2 : ahead > 0 ? 1 : 0]}`; wk.append(u);
  let cum = 0; for (let i = 0; i < 6; i++) { cum += p.B[i]; wk.append(mk("tick", cum)); }
  wk.append(mk("now", Math.min(100, p.pace)));
  $("wkl").textContent = `${fmt(p.used)}% / ${wholeDown(p.pace)}%`;
  // One column per day = that day's budget. Fill = what was REALLY used that day (from the weekly history); the red part at the bottom is what the
  // previous day ran over (it eats into this day). Hover / focus a column for the day's result.
  const ds = self.CUP_budget.days(v.history, p);
  $("cols").innerHTML = ds.map(d => {
    const name = new Date(p.ws + d.i * 864e5).toLocaleDateString("zh-CN", { weekday: "short" });
    let fill = "";
    if (d.state === "data") {
      const dsh = d.b > 0 ? Math.min(1, d.debtIn / d.b) : 0, osh = d.b > 0 ? Math.min(1 - dsh, d.u / d.b) : 0;
      if (dsh > 0) fill += `<i class="d" style="height:${100 * dsh}%;background-color:${COLORS[2]}"></i>`;   // striped: borrowed from the day before
      if (osh > 0) fill += `<i style="height:${100 * osh}%;bottom:${100 * dsh}%;background:${COLORS[d.level]}"></i>`;
    }
    return `<div class="col ${d.state} ${d.today ? "today" : d.i < p.idx ? "past" : ""}" tabindex="0" data-tip="${esc(tipText(d, name)).replace(/"/g, "&quot;")}"><span>${d.b}</span><div class="b" style="height:100px">${fill}</div><span>${name}</span></div>`;
  }).join("");
}
// Hover text of a day column: what was used, and the verdict (over / left).
function tipText(d, name) {
  if (d.state === "future") return `${name}：还没到`;
  if (d.state === "none") return `${name}：没有记录（扩展开始记录之前）`;
  const now = d.today ? "目前" : "";
  const lines = [`${name} · 当天预算 ${d.b}%`, `${d.today ? "今天目前" : "当天"}用了 ${fmt(d.u)}%` + (d.partial ? "（从开始记录算起）" : "")];
  if (d.debtIn > 0) lines.push(`另外要补前一天超出的 ${wholeUp(d.debtIn)}%`);
  lines.push(d.bal > 0 ? `糟糕，${now}超了 ${wholeUp(d.bal)}%` + (d.today ? "" : "，会占用后面的额度")
    : d.bal < 0 ? (wholeDown(-d.bal) > 0 ? `太好了，${now}${d.today ? "还" : ""}余了 ${wholeDown(-d.bal)}%` : `${now}${d.today ? "还" : ""}余不到 1%`) : `${now}刚好用完`);
  return lines.join("\n");
}
// 5-hour session line (1.8.0): what the last API reading said about the 5-hour window. Informational only -- the weekly plan above never uses it.
// Once the reset time has passed, the old number is stale: say so instead of showing it as current.
function sessionText(s, now) {
  if (!s || typeof s.used !== "number") return null;
  const t = s.resetIso ? Date.parse(s.resetIso) : NaN;
  const hm = x => new Date(x).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  if (isFinite(t) && t <= now) return { short: "已重置", line: `5 小时窗口：${hm(t)} 已重置，下次读取后更新`, stale: true };
  const pct = fmt(s.used) + "%";
  return { short: pct + (isFinite(t) ? ` · ${hm(t)} 重置` : ""), line: `5 小时窗口：已用 ${pct}` + (isFinite(t) ? ` · ${hm(t)} 重置` : ""), stale: false };
}
// One short line under the gauge: Weekly reading state + Gist sync state in a few words (details are in 设置与同步).
function statusLine(w, sy, v) {
  const hm = t => t ? new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "";
  const hms = t => t ? new Date(t).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const hasNum = typeof w.used === "number", cap = v && v.capture;
  if (w.state === "failed") return ["bad", "读取失败，" + (hasNum ? "显示上次读数 " + hm(w.at) : "请看设置与同步")];
  if (w.state === "not-ready") {
    const short = cap && cap.state === "failed" && cap.error ? String(cap.error).split(/[（，；]/)[0] : "";
    return ["warn", short ? `没能刷新：${short}` + (hasNum ? "，显示上次读数 " + hm(w.at) : "") : "页面未就绪" + (hasNum ? "，显示上次读数 " + hm(w.at) : "，请打开 设置 → 用量")];
  }
  if (w.state === "reading" && !hasNum) return ["warn", "正在读取…"];
  if (sy.state === "ok") return ["ok", "已同步 " + hms(sy.at || w.at)];
  if (sy.state === "error") return ["bad", "读取正常，同步失败"];
  if (sy.state === "no-token") return ["warn", "读取正常，未填令牌，没有同步"];
  return ["ok", "已更新 " + hms(w.at)];
}

function show(v) {
  const V = window.CUP_view;
  const L = V.live(tabInfo);
  const best = L.best || (tabInfo && tabInfo.tabs.find(t => t.route.usage && t.diag)) || (tabInfo && tabInfo.tabs.find(t => t.diag)) || null;
  const d = (best && best.diag) || v.diag || null;       // live snapshot first, then the last one stored by the background worker
  const gs = v.gist;

  // --- default view: Weekly (reading state only) and Gist sync (token / Gist only) are decided separately
  const w = V.weekly(tabInfo, v), sy = V.sync(v);
  const hasNum = typeof w.used === "number";
  $("wkv").textContent = hasNum ? w.used + "%" : "—";
  $("rst").innerHTML = hasNum ? resetText(w) : "—";
  const wcls = w.state === "ok" ? "ok" : w.state === "failed" ? "bad" : "warn";
  $("wk").className = "box " + wcls;
  $("wknote").textContent = w.state === "ok" ? `读取成功 · ${tm(w.at)}`
    : hasNum ? `${w.msg}（显示上次读数 ${tm(w.at)}）` : w.msg;
  $("sy").className = "box " + sy.cls;
  $("syv").textContent = sy.text;
  $("synote").textContent = [sy.detail, sy.at ? tm(sy.at) : "", v.token ? "Token 已保存" : ""].filter(Boolean).join(" · ");
  drawPlan(w, v);
  const ss = sessionText(v.session, Date.now());
  $("sess").hidden = !ss; $("sess").textContent = ss ? ss.line : ""; $("sess").classList.toggle("stale", !!(ss && ss.stale));
  $("ssv").textContent = ss ? ss.short : "—";
  const [sc, st] = statusLine(w, sy, v); $("status").className = "status center " + sc; $("status").innerHTML = "<i></i>" + esc(st);
  $("reinj").hidden = !(tabInfo && tabInfo.tabs.length && !tabInfo.tabs.every(t => t.injected));

  // --- Advanced Diagnostics (collapsed by default): the former sections 1-3 + safe JSON
  const cand = d && d.candidates && d.candidates.length ? d.candidates.map(c => `${c.value}% ← ${esc(c.titles.join(" / ") || c.label)}`).join("<br>") : "（无）";
  $("sec1").innerHTML = "<b>① 页面读取（content script）</b>" + (tabInfo ? [
    `claude.ai 标签页：${tabInfo.tabs.length} 个，其中脚本已注入：${tabInfo.tabs.filter(t => t.injected).length} 个`,
    ...tabInfo.tabs.map(t => `· ${esc((t.path || "/") + t.hash)} ${t.route.usage ? "【用量页】" : ""}— ${yn(t.injected, "已注入", "未注入" + (t.err ? "（" + esc(t.err) + "）" : ""))}`),
  ].join("<br>") + "<br>" : "探测标签页中…<br>") + (d ? [
    `路由：pathname=<code>${esc(d.route ? d.route.pathname : "")}</code>　hash=<code>${esc(d.route && d.route.hash || "（无）")}</code>`,
    `是否用量页：${yn(d.onUsagePage, "是（经 " + esc(d.route && d.route.via) + "）", "否 — 不会扫描")}`,
    d.note ? esc(d.note) : "",
    d.scanned ? `找到 Weekly 标签：${yn(d.weeklyLabels && d.weeklyLabels.length, esc((d.weeklyLabels || []).join(" | ")), "没有")}` : "",
    d.scanned ? `页面上带 % 的文字块：${d.pctTexts}，进度条：${d.progressbars}，识别成用量行：${d.meters}` : "",
    d.scanned ? `候选数字（已排除 Session 行）：<br>${cand}` : "",
    d.scanned ? `每周读数：${d.ok ? `<span class="y">${d.used}%</span>，重置：${esc(d.reset || "—")}` + (d.resetAt ? `（周${DOW[d.resetAt.dow]} ${String(d.resetAt.hh).padStart(2, "0")}:${String(d.resetAt.mm).padStart(2, "0")}）` : "") : `<span class="n">未识别：${esc(d.reason)}</span>`}` : "",
    d.scanned && !d.ok && d.pctBlocks && d.pctBlocks.length ? "页面上看到的 % 文字：<br>" + d.pctBlocks.map(esc).join("<br>") : "",
  ].filter(Boolean).join("<br>") : "（还没有任何页面快照）");

  $("sec2").innerHTML = "<b>② 消息传递（content → background）</b>" +
    (v.diag ? `${yn(true, "后台收到过页面消息", "")}，最后一次 ${tm(v.diag.receivedAt)}` : yn(false, "", "后台从未收到页面消息（脚本没在 claude.ai 页面里运行，或扩展刚重载、标签页没刷新）")) +
    (d && d.send && d.send.state === "failed" ? `<br><span class="n">页面端发送失败：${esc(d.send.error)}</span>` : "");

  $("sec3").innerHTML = "<b>③ Gist 同步</b>" + (v.token ? "令牌：已保存" : '令牌：<span class="n">未填</span>') + "<br>" +
    (gs ? `${yn(gs.state === "ok" || gs.state === "unchanged", esc(gs.msg), esc(gs.msg))}（${tm(gs.at)}）` : "还没有尝试写入（页面读取成功后才会写）");

  $("tok").placeholder = v.token ? "令牌已保存（重新粘贴可更换）" : "粘贴令牌";
  // The token itself is never part of this object (only tokenSaved: true/false).
  const safe = { version: chrome.runtime.getManifest().version, view: { weekly: { state: w.state, used: hasNum ? w.used : null, msg: w.msg }, sync: { state: sy.state, text: sy.text } },
    tabs: tabInfo && tabInfo.tabs.map(t => ({ path: t.path, hash: t.hash, usagePage: t.route.usage, injected: t.injected, err: t.err })), liveDiag: d, lastStoredDiag: v.diag || null,
    lastGoodWeekly: v.weekly || null, history: v.history ? { ws: v.history.ws, samples: v.history.samples.length } : null, auto: v.auto || null, capture: v.capture || null, lastReadFailure: v.readFail || null, tabScans: v.tabScans || null,
    status: v.status && { ok: v.status.ok, msg: v.status.msg, used: v.status.used, reset: v.status.reset, resetAt: v.status.resetAt, at: v.status.at }, gist: gs || null, session: v.session || null, tokenSaved: !!v.token, refreshMin: v.refreshMin };
  $("diag").textContent = JSON.stringify(safe, null, 1);
}
const load = cb => chrome.storage.local.get({ status: null, diag: null, gist: null, token: "", refreshMin: 3, weekly: null, readFail: null, tabScans: null, auto: null, lastResetAt: null, history: null, capture: null, session: null }, cb);
// Capture = ask the background worker to read the weekly number NOW (works from any page; no usage tab needed). manual = the refresh button
// (may open a background usage tab as a last resort); opening the popup and the 20 s timer never touch any page.
let busy = false;
async function capture(manual) {
  if (busy) return; busy = true;
  const b = $("rf"); b.disabled = true; b.classList.add("spin");
  try { await Promise.race([chrome.runtime.sendMessage({ type: "capture", manual: !!manual }), new Promise(r => setTimeout(r, 20000))]); } catch (e) { /* worker restarting: the next tick retries */ }
  try { tabInfo = await probeTabs(); } catch (e) { /* ignore */ }
  b.disabled = false; b.classList.remove("spin"); busy = false; load(show);
}
load(v => { $("rm").value = v.refreshMin; show(v); capture(false); });      // draw what we have at once, then refresh it
probeTabs().then(r => { tabInfo = r; load(show); });                          // (in parallel) which claude.ai tabs exist / have the script
chrome.storage.onChanged.addListener(() => load(show));
setInterval(() => { if (!document.hidden) capture(false); }, 20000);        // while the window stays open
$("rf").onclick = () => capture(true);
$("reinj").onclick = () => { $("reinj").textContent = "注入中…"; chrome.runtime.sendMessage({ type: "reinject" }, async res => {
  $("reinj").textContent = "在已打开的 claude.ai 标签页重新注入"; await new Promise(r => setTimeout(r, 2500)); tabInfo = await probeTabs(); load(show);
  if (res && res.errors && res.errors.length) $("saved").textContent = "注入失败：" + res.errors[0]; }); };
$("copy").onclick = () => { navigator.clipboard.writeText($("diag").textContent).then(() => { $("saved").textContent = "已复制"; }, () => { $("saved").textContent = "复制失败，请手动选择文字"; }); };
$("save").onclick = () => {
  const o = { refreshMin: Math.max(0, Math.min(60, parseInt($("rm").value, 10) || 0)) };
  const tk = $("tok").value.trim(); if (tk) o.token = tk;
  chrome.storage.local.set(o, () => { $("tok").value = ""; $("saved").textContent = "已保存"; });
};

$("advice").onclick = () => { $("advbox").hidden = !$("advbox").hidden; };

// Instant tooltip for the day columns (a native title tooltip is slow and unreliable inside a popup).
const tip = document.getElementById("tip");
function showTip(el) {
  tip.textContent = el.dataset.tip; tip.hidden = false;
  const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(4, Math.min(document.documentElement.clientWidth - w - 4, r.left + r.width / 2 - w / 2)) + "px";
  tip.style.top = (r.top - h - 6 >= 4 ? r.top - h - 6 : r.bottom + 6) + "px";      // above the element, or below it when it sits at the top edge
}
const colOf = e => e.target.closest && e.target.closest(".col");
$("cols").addEventListener("mouseover", e => { const c = colOf(e); if (c) showTip(c); });
$("cols").addEventListener("mouseout", () => { tip.hidden = true; });
$("cols").addEventListener("focusin", e => { const c = colOf(e); if (c) showTip(c); });
$("cols").addEventListener("focusout", () => { tip.hidden = true; });
$("rf").addEventListener("mouseenter", () => showTip($("rf")));
$("rf").addEventListener("mouseleave", () => { tip.hidden = true; });
$("rf").addEventListener("focus", () => showTip($("rf")));
$("rf").addEventListener("blur", () => { tip.hidden = true; });
