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
  $("wk").className = "card " + wcls;
  $("wknote").textContent = w.state === "ok" ? `读取成功 · ${tm(w.at)}`
    : hasNum ? `${w.msg}（显示上次读数 ${tm(w.at)}）` : w.msg;
  $("sy").className = "card " + sy.cls;
  $("syv").textContent = sy.text;
  $("synote").textContent = [sy.detail, sy.at ? tm(sy.at) : "", v.token ? "Token 已保存" : ""].filter(Boolean).join(" · ");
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
    lastGoodWeekly: v.weekly || null, auto: v.auto || null, lastReadFailure: v.readFail || null, tabScans: v.tabScans || null,
    status: v.status && { ok: v.status.ok, msg: v.status.msg, used: v.status.used, reset: v.status.reset, resetAt: v.status.resetAt, at: v.status.at }, gist: gs || null, tokenSaved: !!v.token, refreshMin: v.refreshMin };
  $("diag").textContent = JSON.stringify(safe, null, 1);
}
const load = cb => chrome.storage.local.get({ status: null, diag: null, gist: null, token: "", refreshMin: 3, weekly: null, readFail: null, tabScans: null, auto: null }, cb);
load(v => { $("rm").value = v.refreshMin; show(v); });
probeTabs().then(r => { tabInfo = r; load(show); });
chrome.storage.onChanged.addListener(() => load(show));
$("reinj").onclick = () => { $("reinj").textContent = "注入中…"; chrome.runtime.sendMessage({ type: "reinject" }, async res => {
  $("reinj").textContent = "在已打开的 claude.ai 标签页重新注入"; await new Promise(r => setTimeout(r, 2500)); tabInfo = await probeTabs(); load(show);
  if (res && res.errors && res.errors.length) $("saved").textContent = "注入失败：" + res.errors[0]; }); };
$("refresh").onclick = async () => {   // manual refresh = the same action the timer performs, on every injected usage tab
  const btn = $("refresh"), usage = ((tabInfo && tabInfo.tabs) || []).filter(t => t.route.usage && t.injected);
  if (!usage.length) { $("saved").textContent = "没有可刷新的用量页（请先打开 设置 → 用量）"; return; }
  btn.disabled = true; btn.textContent = "刷新中…"; $("saved").textContent = "";
  for (const t of usage) { try { await chrome.tabs.sendMessage(t.id, { type: "refresh" }); } catch (e) { /* tab gone */ } }
  await new Promise(r => setTimeout(r, 3500)); tabInfo = await probeTabs(); load(show);
  btn.disabled = false; btn.textContent = "手动刷新";
};
$("copy").onclick = () => { navigator.clipboard.writeText($("diag").textContent).then(() => { $("saved").textContent = "已复制"; }, () => { $("saved").textContent = "复制失败，请手动选择文字"; }); };
$("save").onclick = () => {
  const o = { refreshMin: Math.max(0, Math.min(60, parseInt($("rm").value, 10) || 0)) };
  const tk = $("tok").value.trim(); if (tk) o.token = tk;
  chrome.storage.local.set(o, () => { $("tok").value = ""; $("saved").textContent = "已保存"; });
};
