"use strict";
// Content script. Injected on every claude.ai page (claude.ai is a single-page app: Settings -> Usage is a client-side navigation, and the real
// address is a hash route: https://claude.ai/new#settings/usage). The script itself decides, from pathname + hash, whether this is the usage page. It ALWAYS reports a diagnostic snapshot to the background worker, so "not injected" and "nothing recognised" can be told apart.
(function () {
  const me = {}; window.__cupInst = me;               // a newer injection (re-inject / extension reload) takes over; the older instance stops itself
  const alive = () => window.__cupInst === me;
  const here = () => window.CUP_route(location.pathname, location.hash);   // pathname AND hash (/new#settings/usage)
  const onUsage = () => here().usage;
  const SESS = /session|5[\s-]?hour|5\s*小时|会话/i;
  // Current Session text and numbers are never stored or shown (see probe)
  const clean = s => (s || "").replace(/\s+/g, " ").trim();
  let scans = 0, timer = 0, lastDiag = null, lastSend = { state: "never" }, seenUsagePage = false;

  // Mask a block when it, or the row around it (ancestors up to ~220 chars of text), mentions a session.
  function rowText(e) { let n = e, t = clean(e.textContent); while (n.parentElement && clean(n.parentElement.textContent).length <= 220) { n = n.parentElement; t = clean(n.textContent); } return t; }
  function probe() {
    const out = { pctBlocks: [], weeklyLabels: [], pctTexts: 0, progressbars: document.querySelectorAll('[role="progressbar"]').length };
    const all = document.body ? [...document.body.querySelectorAll("*")] : [];
    for (const e of all) {
      if (/^(script|style|noscript|template)$/i.test(e.tagName)) continue;
      const t = clean(e.textContent);
      if (t.length <= 60 && t.includes("%") && /\d\s*%/.test(t) && ![...e.children].some(c => /\d\s*%/.test(c.textContent))) { out.pctTexts++; if (out.pctBlocks.length < 12) out.pctBlocks.push(SESS.test(rowText(e)) ? "[session row, hidden]" : t); }
      const own = clean([...e.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(""));
      if (own && own.length <= 40 && window.CUP_weekKind && window.CUP_weekKind(own) && out.weeklyLabels.length < 6) out.weeklyLabels.push(own);
    }
    return out;
  }

  function scan() {
    if (!alive()) return null;
    scans++;
    const route = here();
    const diag = { injected: true, version: chrome.runtime.getManifest().version, url: location.origin + location.pathname + location.hash, route, onSettings: route.settings, onUsagePage: route.usage, at: Date.now(), scans };
    let reading = null;
    if (route.usage) {
      let r;
      try { r = window.CUP_parse(document); } catch (e) { r = { ok: false, reason: "解析出错：" + e.message, candidates: [], meters: 0 }; }
      const pr = probe();
      Object.assign(diag, { scanned: true, ok: r.ok, reason: r.reason || "", used: r.used, reset: r.reset, resetAt: r.resetAt, meters: r.meters, candidates: r.candidates, ...pr });
      seenUsagePage = true; reading = r;     // on the real usage page we always report, even "nothing found"
    } else {
      diag.scanned = false; seenUsagePage = false; clearTimeout(timer);
      diag.note = `不在用量页，未扫描（pathname=${route.pathname}　hash=${route.hash || "（无）"}）`;
    }
    diag.send = lastSend;
    lastDiag = diag;
    try {
      chrome.runtime.sendMessage({ type: "scan", diag, reading }, () => { lastSend = chrome.runtime.lastError ? { state: "failed", error: chrome.runtime.lastError.message, at: Date.now() } : { state: "ok", at: Date.now() }; });
    } catch (e) { lastSend = { state: "failed", error: "扩展已重新加载，请刷新此标签页（" + e.message + "）", at: Date.now() }; }
    return diag;
  }
  const later = () => { if (!alive()) return; clearTimeout(timer); timer = setTimeout(scan, 1500); };

  // The popup asks for a fresh snapshot (also tells it the script really is running in this tab).
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (m && m.type === "ping" && alive()) { const d = scan(); reply({ diag: d || lastDiag }); }
    if (m && m.type === "refresh" && alive()) { const mode = refresh(true); if (mode === "button") setTimeout(scan, 2500); reply({ mode }); }   // manual refresh (popup button): same action as the timer
  });

  new MutationObserver(() => { if (onUsage()) later(); }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  // Route changes without a page load: hashchange (#settings/usage), popstate (back/forward) and history.pushState (no event; caught by the poll).
  let lastKey = location.pathname + location.hash;
  function routeChanged() {
    if (!alive()) return;
    const k = location.pathname + location.hash;
    if (k === lastKey) return;
    lastKey = k;
    if (onUsage()) later(); else scan();    // entering the usage page: scan once the page has rendered; leaving it: report "not on usage page" at once
  }
  window.addEventListener("hashchange", routeChanged);
  window.addEventListener("popstate", routeChanged);
  const iv = setInterval(() => { if (!alive()) clearInterval(iv); else routeChanged(); }, 1000);
  setTimeout(scan, 1200);
  const iv2 = setInterval(() => { if (!alive()) clearInterval(iv2); else if (onUsage()) scan(); }, 30000);

  // Auto refresh: click the page's own refresh control; fall back to reloading the tab only if there is none (usage page only).
  function refresh(defer) {     // defer = manual popup button: answer first, reload a moment later
    if (!alive() || !seenUsagePage || !onUsage()) return null;
    const btn = [...document.querySelectorAll("button,[role=button]")].find(b =>
      /refresh|刷新|reload/i.test((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "")));
    if (btn) { btn.click(); return "button"; }
    if (defer) setTimeout(() => location.reload(), 100); else location.reload();
    return "reload";
  }
  let rt = 0;
  function arm(min) { clearInterval(rt); if (min > 0) rt = setInterval(refresh, Math.max(1, min) * 60000); }
  try {
    chrome.storage.local.get({ refreshMin: 3 }, v => arm(v.refreshMin));
    chrome.storage.onChanged.addListener((c, a) => { if (a === "local" && c.refreshMin) arm(c.refreshMin.newValue); });
  } catch (e) { /* context invalidated */ }
})();
