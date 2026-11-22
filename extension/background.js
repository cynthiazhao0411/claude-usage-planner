"use strict";
importScripts("gist.js", "route.js", "budget.js");

// State lives in chrome.storage.local because the service worker is stopped and restarted at will.
//   token, gistId        sync target
//   lastSent             signature of the last weekly reading we wrote ("used|reset dow-hh:mm"); we only write when it CHANGES, so manual +/- in the planner is not overwritten
//   status               what the popup shows
const get = k => chrome.storage.local.get(k);
const set = o => chrome.storage.local.set(o);
const gistState = (state, msg, detail) => set({ gist: { state, msg, detail: detail || "", at: Date.now() } });   // "Gist sync" result, separate from "page read" result (no token is ever stored here)

function badge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

// Toolbar badge = what is left of TODAY'S budget (same number and colour as the planner), not the weekly %.
// Reset moment: the one just read from the page; if the page text is relative ("in 3 days") use the last absolute one seen, else Monday 00:00.
async function dailyBadge(m) {
  let { lastResetAt } = await get("lastResetAt");
  if (m.resetAt) { lastResetAt = m.resetAt; await set({ lastResetAt }); }
  const b = self.CUP_budget.badge(m.used, lastResetAt, Date.now());
  badge(b.text, b.color);
}

let queue = Promise.resolve();  // handle readings one at a time so two tabs cannot interleave writes

async function onReading(m) {
  const { token, gistId, lastSent } = await get(["token", "gistId", "lastSent"]);
  const at = Date.now();
  if (m.ok && m.period !== "week") m = { ok: false, reason: "读数不是明确的每周数字，未写入", candidates: m.candidates };  // safety net: only a clearly weekly reading may be written
  if (!m.ok) {
    await set({ status: { ok: false, at, msg: m.reason, candidates: m.candidates }, readFail: { at, reason: m.reason } });   // "weekly" (last good reading) is deliberately kept
    await gistState("skipped", "页面没读到明确的每周数字，所以没有写入 Gist");
    badge("?", "#b45309");
    return;
  }
  const info = { used: m.used, label: m.label, reset: m.reset, resetAt: m.resetAt, candidates: m.candidates };
  await set({ weekly: { used: m.used, label: m.label, reset: m.reset, resetAt: m.resetAt, at }, readFail: null });   // last good Weekly reading; independent of token / Gist outcome
  // Reset part of the signature is only the ABSOLUTE parsed reset; relative texts ("in 3 days") change every hour and must not trigger writes.
  const rs = m.resetAt ? m.resetAt.dow + "-" + m.resetAt.hh + ":" + m.resetAt.mm : "";
  const sig = m.used + "|" + rs;
  const [lastUsed, lastReset] = String(lastSent == null ? "" : lastSent).split("|");
  const unchanged = lastUsed === String(m.used) && (!rs || lastReset === rs);
  if (!token) { await set({ status: { ok: false, at, msg: "还没填 GitHub 令牌", ...info } }); await gistState("no-token", "页面读取成功，但还没填 GitHub 令牌，未写入 Gist"); badge("!", "#b91c1c"); return; }
  if (unchanged) {  // unchanged: just refresh the "last seen" time
    await set({ status: { ok: true, at, msg: "已同步（数字没变）", ...info } });
    const { lastWriteAt } = await get("lastWriteAt");
    await gistState("unchanged", "Gist 已是最新（数字和重置时间没变）" + (lastWriteAt ? "，上次写入 " + new Date(lastWriteAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : ""));
    await dailyBadge(m);
    return;
  }
  try {
    const id = await CUP_gist.pushWeekly(fetch, token, gistId, m.used, Date.now(), { text: m.reset, at: m.resetAt });
    await set({ gistId: id, lastSent: rs || lastReset == null ? sig : m.used + "|" + lastReset, status: { ok: true, at, msg: "已写入 Gist", ...info } });
    await set({ lastWriteAt: Date.now() });
    await gistState("ok", "已写入 Gist " + String(id).slice(0, 7) + "…");
    await dailyBadge(m);
  } catch (e) {
    const code = String(e.message);
    const msg = code === "http-401" || code === "http-403" ? "令牌无效或没有 gist 权限" : "写入失败：" + code;
    await set({ status: { ok: false, at, msg, ...info } });
    await gistState("error", "页面读取成功，但 Gist 写入失败：" + msg, msg);
    badge("!", "#b91c1c");
  }
}

// Re-inject the content script into claude.ai tabs that were already open (Chrome does not inject into existing tabs on install / reload / update).
async function injectAll() {
  const res = { tabs: 0, ok: 0, errors: [] };
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "https://claude.ai/*" }); } catch (e) { res.errors.push(String(e.message)); }
  for (const t of tabs) {
    res.tabs++;
    try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["route.js", "parse.js", "content.js"] }); res.ok++; }
    catch (e) { res.errors.push(String(e.message).slice(0, 80)); }
  }
  return res;
}
chrome.runtime.onInstalled.addListener(() => { injectAll(); ensureAlarm().catch(() => {}); });
chrome.runtime.onStartup.addListener(() => { injectAll(); ensureAlarm().catch(() => {}); });

// Remember the last snapshot per tab (tabScans) and the last "interesting" one (diag). A scan of an ordinary page (/new, /chat/...) must NOT
// overwrite a usage-page snapshot that came from a DIFFERENT tab; it may overwrite it only when the same tab has left the usage page.
async function recordScan(d0, sender) {
  const tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
  const now = Date.now();
  const d = { ...d0, receivedAt: now, tabId };
  const { diag: prev, tabScans } = await get(["diag", "tabScans"]);
  const upd = {};
  if (!(d.scanned !== true && prev && prev.scanned === true && prev.tabId != null && prev.tabId !== tabId)) upd.diag = d;
  if (tabId != null) {
    const ts = { ...(tabScans || {}) };
    ts[tabId] = { path: d.route && d.route.pathname, hash: d.route && d.route.hash, usage: !!d.onUsagePage, scanned: d.scanned === true, ok: d.ok === true, at: now };
    for (const k of Object.keys(ts)) if (now - ts[k].at > 3600000) delete ts[k];
    upd.tabScans = ts;
  }
  await set(upd);
}
if (chrome.tabs && chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(async tabId => {
  const { tabScans } = await get("tabScans");
  if (tabScans && tabScans[tabId]) { delete tabScans[tabId]; await set({ tabScans }); }
});

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m && m.type === "scan") {
    queue = queue.then(async () => {
      await recordScan(m.diag, sender);                                  // proves content script -> background messaging works
      if (m.reading) await onReading(m.reading);
    }).catch(() => {}).then(() => reply({}));
    return true;
  }
  if (m && m.type === "reading") { queue = queue.then(() => onReading(m)).catch(() => {}).then(() => reply({})); return true; }   // old message type, kept for tests
  if (m && m.type === "reinject") { injectAll().then(reply); return true; }
});

// ---- Background schedule (preparation for automation; 1.3.1 only SCHEDULES and RECORDS, it does not open or refresh any tab yet).
// One named alarm, period = the existing "auto refresh interval" setting (0 = none). chrome.alarms wakes the service worker, survives it being stopped,
// but is not guaranteed to survive a browser restart -> ensureAlarm() is idempotent and runs on install, on browser start, on every worker start and when the setting changes.
const ALARM = "cup-auto";
async function ensureAlarm() {
  if (!chrome.alarms) return;
  const { refreshMin } = await chrome.storage.local.get({ refreshMin: 3 });
  const min = Math.max(0, Math.min(60, Math.round(Number(refreshMin)) || 0));
  const cur = await chrome.alarms.get(ALARM);
  if (!min) { if (cur) await chrome.alarms.clear(ALARM); await set({ auto: { ...((await get("auto")).auto || {}), periodMin: 0, scheduledAt: null } }); return; }
  if (!cur || cur.periodInMinutes !== min) { await chrome.alarms.create(ALARM, { delayInMinutes: min, periodInMinutes: min }); await set({ auto: { ...((await get("auto")).auto || {}), periodMin: min, scheduledAt: Date.now() } }); }
}
let tickQueue = Promise.resolve();
if (chrome.alarms) chrome.alarms.onAlarm.addListener(a => {
  if (a.name !== ALARM) return;
  tickQueue = tickQueue.then(async () => {
    let tabs = []; try { tabs = await chrome.tabs.query({ url: "https://claude.ai/*" }); } catch (e) { /* ignore */ }
    const usage = tabs.filter(t => { try { const u = new URL(t.url); return self.CUP_route(u.pathname, u.hash).usage; } catch (e) { return false; } }).length;
    const prev = (await get("auto")).auto || {};
    await set({ auto: { ...prev, ticks: (prev.ticks || 0) + 1, lastTickAt: Date.now(), lastTick: { claudeTabs: tabs.length, usageTabs: usage, action: "none (automation not implemented yet)" } } });
  }).catch(() => {});
});
ensureAlarm().catch(() => {});   // every service-worker start
// If the token changes, forget the cached gist and force a rewrite on the next reading.
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.token) chrome.storage.local.remove(["gistId", "lastSent"]);
  if (area === "local" && ch.refreshMin) ensureAlarm().catch(() => {});
});
