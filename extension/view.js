"use strict";
// Pure view logic for the popup (no DOM, no chrome.*), so it can be unit-tested in Node.
// Weekly reading state and Gist sync state are INDEPENDENT: a missing / revoked token never turns a successful Weekly reading into "not read".
//   weekly(tabInfo, v) -> { state, used, reset, resetAt, at, live, msg }
//     state: "ok"        a usage tab is read right now (live)
//            "reading"   probing tabs / usage tab present but not scanned yet
//            "not-ready" no claude.ai tab / script not injected / no tab on Settings -> Usage (last stored reading, if any, is still returned)
//            "failed"    a usage tab was scanned and no clear weekly number was found (last stored reading, if any, is still returned)
//   sync(v) -> { state, text, detail, cls, at }   (token / Gist only)
(function (root) {
  const num = x => typeof x === "number" && isFinite(x);

  function live(tabInfo) {
    const tabs = (tabInfo && tabInfo.tabs) || [];
    const usage = tabs.filter(t => t.route && t.route.usage);
    const scanned = usage.filter(t => t.diag && t.diag.scanned);
    // A plain /new or /chat/... tab can never be "best": only usage-route tabs are looked at.
    const good = scanned.filter(t => t.diag.ok && num(t.diag.used)).sort((a, b) => (b.diag.at || 0) - (a.diag.at || 0));
    return { tabs, usage, scanned, best: good[0] || null, failed: scanned.find(t => !t.diag.ok) || null };
  }

  const FRESH = 15 * 60000;   // a capture (API / page) newer than this counts as a live reading
  function weekly(tabInfo, v, now) {
    v = v || {}; now = now == null ? Date.now() : now;
    const L = live(tabInfo), w = v.weekly, cap = v.capture;
    const last = w && num(w.used) ? { used: w.used, reset: w.reset, resetAt: w.resetAt, at: w.at } : {};
    const why = cap && cap.state === "failed" && cap.error ? "；" + cap.error : "";     // why the latest capture failed (not logged in, offline ...)
    // The background capture (API, works from any page) is a live reading too, unless an open usage tab was read even more recently.
    if (cap && cap.state === "ok" && w && num(w.used) && now - w.at < FRESH && !(L.best && (L.best.diag.at || 0) > w.at))
      return { state: "ok", used: w.used, reset: w.reset, resetAt: w.resetAt, at: w.at, live: true, via: w.via || "api", msg: "读取成功" };
    if (L.best) { const d = L.best.diag; return { state: "ok", used: d.used, reset: d.reset, resetAt: d.resetAt, at: d.at, live: true, msg: "读取成功" }; }
    if (!tabInfo) return { state: "reading", ...last, msg: "正在读取…" };
    if (L.failed) return { state: "failed", ...last, msg: "读取失败：" + (L.failed.diag.reason || "没识别出每周数字") };
    if (!L.tabs.length) return { state: "not-ready", ...last, msg: "页面未就绪：没有打开的 claude.ai 标签页，请打开 设置 → 用量" + why };
    if (!L.tabs.some(t => t.injected)) return { state: "not-ready", ...last, msg: "页面未就绪：标签页里没有扩展脚本，请点“重新注入”或刷新标签页" + why };
    if (!L.usage.length) return { state: "not-ready", ...last, msg: "页面未就绪：请在 claude.ai 打开 设置 → 用量" + why };
    return { state: "reading", ...last, msg: "正在读取…" };   // usage tab is there and injected, first scan not reported yet
  }

  function sync(v) {
    v = v || {};
    const g = v.gist;
    if (!v.token) return { state: "no-token", text: "等待配置 Token", detail: "", cls: "warn" };
    if (!g) return { state: "waiting", text: "等待首次同步", detail: "", cls: "warn" };
    if (g.state === "ok") return { state: "ok", text: "已同步", detail: "", cls: "ok", at: g.at };
    if (g.state === "unchanged") return { state: "ok", text: "已同步", detail: "数字没变，Gist 已是最新", cls: "ok", at: g.at };
    if (g.state === "error") return { state: "error", text: "同步失败", detail: g.detail || g.msg || "", cls: "bad", at: g.at };
    if (g.state === "skipped") return { state: "waiting", text: "等待读取", detail: "还没读到明确的每周数字，未写入", cls: "warn", at: g.at };
    if (g.state === "no-token") return { state: "waiting", text: "等待同步", detail: "Token 已保存，下次读取后写入", cls: "warn" };   // stale record from before the token was saved
    return { state: "waiting", text: g.msg || "等待同步", detail: "", cls: "warn", at: g.at };
  }

  root.CUP_view = { weekly, sync, live };
  if (typeof module !== "undefined") module.exports = root.CUP_view;
})(typeof window !== "undefined" ? window : globalThis);
