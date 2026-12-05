"use strict";
importScripts("gist.js", "route.js", "budget.js", "usage-api.js");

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

// Reset moment: the one just read from the page; if the page text is relative ("in 3 days") use the last absolute one seen, else Monday 00:00 (planner default).
async function resetFor(m) {
  let { lastResetAt } = await get("lastResetAt");
  if (m.resetAt) { lastResetAt = m.resetAt; await set({ lastResetAt }); }
  return lastResetAt;
}
// Toolbar badge = what is left of TODAY'S budget (same number and colour as the popup / planner), not the weekly %.
async function dailyBadge(m) {
  const b = self.CUP_budget.badge(m.used, await resetFor(m), Date.now());
  badge(b.text, b.color);
}
// Temporary weekly history (storage key "history" = { ws, samples: [[time, weekly%], ...] }): one sample per CHANGE of the weekly number, current week only.
// A new week (different week start) or a lower number than before (the quota was reset) starts it again from scratch, so it never grows beyond one week.
// The popup turns it into real per-day usage (budget.js days()). Independent of token / Gist.
async function recordHistory(m) {
  const now = Date.now(), ws = self.CUP_budget.plan(m.used, await resetFor(m), now).ws;
  let { history } = await get("history");
  const last = history && history.ws === ws && Array.isArray(history.samples) ? history.samples[history.samples.length - 1] : null;
  if (!last || m.used < last[1] - 1.5) history = { ws, samples: [] };     // a real drop = the quota was reset. A drop of <= 1.5 points is just rounding between the API (one decimal) and the page (whole number): ignored below
  const L = history.samples[history.samples.length - 1];
  if (!L || m.used > L[1]) { history.samples.push([now, m.used]); await set({ history }); }
}

let queue = Promise.resolve();  // handle readings one at a time so two tabs (or a tab and a background capture) cannot interleave writes
const enqueue = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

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
  await set({ weekly: { used: m.used, label: m.label, reset: m.reset, resetAt: m.resetAt, at, via: m.source === "api" ? "api" : "page" }, readFail: null });   // last good Weekly reading; independent of token / Gist outcome
  if (m.session) await set({ session: { used: m.session.used, resetIso: m.session.resetIso, at } });   // 5-hour session (API only); shown beside the weekly plan, never mixed into it
  await recordHistory(m).catch(() => {});   // weekly history for the popup's real daily columns (never blocks the Gist write)
  // Reset part of the signature is only the ABSOLUTE parsed reset; relative texts ("in 3 days") change every hour and must not trigger writes.
  const rs = m.resetAt ? m.resetAt.dow + "-" + m.resetAt.hh + ":" + m.resetAt.mm : "";
  const ss = m.session ? String(m.session.used) + "@" + (m.session.resetIso || "") : "";
  const sig = m.used + "|" + rs + "|" + ss;
  const [lastUsed, lastReset, lastSess] = String(lastSent == null ? "" : lastSent).split("|");
  const unchanged = lastUsed === String(m.used) && (!rs || lastReset === rs) && (!ss || lastSess === ss);
  if (!token) { await set({ status: { ok: false, at, msg: "还没填 GitHub 令牌", ...info } }); await gistState("no-token", "页面读取成功，但还没填 GitHub 令牌，未写入 Gist"); badge("!", "#b91c1c"); return; }
  if (unchanged) {  // unchanged: just refresh the "last seen" time
    await set({ status: { ok: true, at, msg: "已同步（数字没变）", ...info } });
    const { lastWriteAt } = await get("lastWriteAt");
    await gistState("unchanged", "Gist 已是最新（数字和重置时间没变）" + (lastWriteAt ? "，上次写入 " + new Date(lastWriteAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : ""));
    await dailyBadge(m);
    return;
  }
  try {
    const id = await CUP_gist.pushWeekly(fetch, token, gistId, m.used, Date.now(), { text: m.reset, at: m.resetAt }, m.session || null);
    await set({ gistId: id, lastSent: m.used + "|" + (rs || lastReset || "") + "|" + (ss || lastSess || ""), status: { ok: true, at, msg: "已写入 Gist", ...info } });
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
chrome.runtime.onInstalled.addListener(async d => {
  injectAll();
  // 1.7.0: capture no longer needs a usage page or a page reload, so the old 3-minute default is replaced by 1 minute (once).
  try { const v = await get(["refreshMin", "migrated170"]); if (!v.migrated170) { await set({ migrated170: true, ...(v.refreshMin === 3 || v.refreshMin == null ? { refreshMin: 1 } : {}) }); } } catch (e) { /* ignore */ }
  ensureAlarm().catch(() => {}); captureNow({ why: "install" }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { injectAll(); ensureAlarm().catch(() => {}); captureNow({ why: "startup" }).catch(() => {}); });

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
      if (m.reading) { await onReading(m.reading); readingWaiters.splice(0).forEach(f => f(m.reading)); }
    }).catch(() => {}).then(() => reply({}));
    return true;
  }
  if (m && m.type === "capture") { captureNow({ manual: !!m.manual, why: m.manual ? "manual" : "popup" }).then(reply, e => reply({ ok: false, error: String(e && e.message || e) })); return true; }   // popup: refresh button / popup opened
  if (m && m.type === "reading") { queue = queue.then(() => onReading(m)).catch(() => {}).then(() => reply({})); return true; }   // old message type, kept for tests
  if (m && m.type === "reinject") { injectAll().then(reply); return true; }
});

// ---- Capture: get the weekly number NOW, from wherever claude.ai is reachable. Three tiers, first success wins:
//   1. API from this service worker (browser's own claude.ai sign-in; works from ANY page / with NO claude.ai tab open)
//   2. the same API request run inside an open claude.ai tab (same-origin; for when the worker's request is blocked, e.g. a Cloudflare check)
//   3. read the usage page itself (parse.js): an open usage tab is refreshed; for a MANUAL refresh with none open, one is opened in the background and closed again
// Only a clear weekly number goes into onReading(); a failed capture only updates `capture` (the last good reading stays on screen).
const isUsageTab = t => { try { const u = new URL(t.url); return self.CUP_route(u.pathname, u.hash).usage; } catch (e) { return false; } };
const claudeTabs = async () => { try { return await chrome.tabs.query({ url: "https://claude.ai/*" }); } catch (e) { return []; } };
const readingWaiters = [];
// Resolves with the first OK page reading, or (at the timeout) with the last failed one / null.
function waitForReading(ms) {
  return new Promise(res => {
    let last = null, done = false;
    const fin = v => { if (done) return; done = true; clearTimeout(tm); const i = readingWaiters.indexOf(f); if (i >= 0) readingWaiters.splice(i, 1); res(v); };
    const f = r => { last = r; if (r && r.ok) fin(r); else readingWaiters.push(f); };   // a failed scan (page still rendering) keeps waiting
    const tm = setTimeout(() => fin(last), ms);
    readingWaiters.push(f);
  });
}
const apiErr = code => {
  code = String(code || "");
  if (/^http-(401|403)$/.test(code)) return "没有登录 claude.ai，或被网站拦截（请先在浏览器登录 claude.ai）";
  if (code === "not-json") return "claude.ai 返回的不是数据（可能在做安全验证），请打开一次 claude.ai";
  if (code === "no-org") return "没找到 claude.ai 账户信息";
  if (/failed to fetch|networkerror|load failed/i.test(code)) return "网络不通，没连上 claude.ai";
  return "读取失败：" + code.slice(0, 80);
};

async function viaApi(tabs) {
  const { orgId } = await get("orgId");
  let res = null, err = "";
  try { res = await self.CUP_usageApi.fetchUsage(fetch, orgId); } catch (e) { err = String(e && e.message || e); }
  if (!res && tabs.length) {   // tier 2: same request from inside a claude.ai tab
    try {
      const target = { tabId: tabs[0].id };
      await chrome.scripting.executeScript({ target, files: ["usage-api.js"] });
      const out = await chrome.scripting.executeScript({ target, args: [orgId || null], func: async org => {
        try { return { ok: true, ...(await self.CUP_usageApi.fetchUsage((u, o) => fetch(u, o), org)) }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } } });
      const r = out && out[0] && out[0].result;
      if (r && r.ok) res = r; else if (r && r.error) err = r.error;
    } catch (e) { /* tab not scriptable (discarded / loading): keep the first error */ }
  }
  if (!res) return { err };
  if (res.orgId && res.orgId !== orgId) await set({ orgId: res.orgId });
  return { reading: res.reading };
}

// opts.manual = refresh button (may open a background usage tab); opts.reload = may reload / click refresh on an open usage tab (button + timer only).
// Anything else (popup opened, tab switched) only asks an open usage tab to re-read what it already shows, so no page is ever disturbed by it.
async function viaPage(tabs, opts) {
  const usage = tabs.find(isUsageTab), manual = !!opts.manual, reload = manual || !!opts.reload;
  let opened = null;
  if (!usage && !manual) return null;            // automatic captures never open tabs
  const wait = waitForReading(manual ? 15000 : reload ? 8000 : 4000);
  if (usage) { try { await chrome.tabs.sendMessage(usage.id, { type: reload ? "refresh" : "ping" }); } catch (e) { await injectAll(); } }
  else { try { opened = await chrome.tabs.create({ url: "https://claude.ai/settings/usage", active: false }); } catch (e) { /* ignore */ } }
  const got = await wait;
  if (opened) chrome.tabs.remove(opened.id).catch(() => {});
  return got || { ok: false, reason: "超时，页面上没读到数字" };
}

let capturing = null, lastCaptureAt = 0;
function captureNow(opts) {
  if (capturing) return capturing;               // single flight: ten triggers at once = one request
  capturing = (async () => {
    const manual = !!(opts && opts.manual), why = (opts && opts.why) || "", tabs = await claudeTabs();
    let out = { ok: false, via: "", error: "" };
    const a = await viaApi(tabs);
    if (a.reading && a.reading.ok) { await enqueue(() => onReading(a.reading)); out = { ok: true, via: "api", used: a.reading.used }; }
    else {
      const apiMsg = a.reading ? a.reading.reason : apiErr(a.err);
      const p = await viaPage(tabs, { manual, reload: why === "alarm" });
      if (p && p.ok) out = { ok: true, via: "page", used: p.used };    // onReading() was already called by the scan message
      else out = { ok: false, via: "", error: apiMsg + (p && p.reason ? "；页面：" + p.reason : "") };
    }
    await set({ capture: { state: out.ok ? "ok" : "failed", via: out.via, error: out.error, why, at: Date.now() } });
    return out;
  })().finally(() => { capturing = null; lastCaptureAt = Date.now(); });
  return capturing;
}

// Event triggers ("随用随变"): refresh when you could have just used Claude, instead of waiting for the timer.
const soon = (min) => { if (Date.now() - lastCaptureAt >= min) captureNow({ why: "event" }).catch(() => {}); };
const isClaude = t => !!(t && /^https:\/\/claude\.ai\//.test(t.url || ""));
if (chrome.tabs.onActivated) chrome.tabs.onActivated.addListener(async i => { const t = await chrome.tabs.get(i.tabId).catch(() => null); if (isClaude(t)) soon(15000); });   // switched to a claude.ai tab: throttled to once per 15 s
if (chrome.tabs.onUpdated) chrome.tabs.onUpdated.addListener((id, ch, t) => { if (ch.status === "complete" && isClaude(t)) soon(15000); });
// A reply from Claude just finished (the chat completion request completed) -> the quota moved: capture a few seconds later (debounced).
let doneTimer = 0;
if (chrome.webRequest && chrome.webRequest.onCompleted) chrome.webRequest.onCompleted.addListener(() => {
  clearTimeout(doneTimer); doneTimer = setTimeout(() => captureNow({ why: "reply" }).catch(() => {}), 3000);
}, { urls: ["https://claude.ai/api/*completion*"] });

// ---- Background schedule (preparation for automation; 1.3.1 only SCHEDULES and RECORDS, it does not open or refresh any tab yet).
// One named alarm, period = the existing "auto refresh interval" setting (0 = none). chrome.alarms wakes the service worker, survives it being stopped,
// but is not guaranteed to survive a browser restart -> ensureAlarm() is idempotent and runs on install, on browser start, on every worker start and when the setting changes.
const ALARM = "cup-auto";
async function ensureAlarm() {
  if (!chrome.alarms) return;
  const { refreshMin } = await chrome.storage.local.get({ refreshMin: 1 });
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
    const usage = tabs.filter(isUsageTab).length;
    const r = await captureNow({ why: "alarm" }).catch(e => ({ ok: false, error: String(e && e.message || e) }));
    const prev = (await get("auto")).auto || {};
    await set({ auto: { ...prev, ticks: (prev.ticks || 0) + 1, lastTickAt: Date.now(), lastTick: { claudeTabs: tabs.length, usageTabs: usage, action: "capture", ok: !!r.ok, via: r.via || "", error: r.error || "" } } });
  }).catch(() => {});
});
ensureAlarm().catch(() => {});   // every service-worker start
// If the token changes, forget the cached gist and force a rewrite on the next reading.
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === "local" && ch.token) chrome.storage.local.remove(["gistId", "lastSent"]);
  if (area === "local" && ch.refreshMin) ensureAlarm().catch(() => {});
});
