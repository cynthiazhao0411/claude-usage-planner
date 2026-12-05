"use strict";
// Direct capture of the WEEKLY usage from claude.ai, with the sign-in the browser already has (no page needs to be open on Settings -> Usage).
//   GET https://claude.ai/api/organizations            -> [{ uuid, capabilities, ... }]   (the account's organisation id; cached by the caller)
//   GET https://claude.ai/api/organizations/{id}/usage -> { five_hour: {utilization, resets_at}, seven_day: {utilization, resets_at}, ... }
// This is the same data the Settings -> Usage page draws, but it is an UNDOCUMENTED endpoint: if claude.ai changes it, fetchUsage() throws / returns
// ok:false and the caller falls back to reading the usage page (parse.js). seven_day drives the weekly planner; five_hour (the 5-hour session) is carried
// alongside as reading.session = { used, resetIso } (1.8.0) and is shown separately -- it never changes the weekly number or the daily budget.
// Pure functions (fetch is passed in), so the same file runs in the service worker, inside a claude.ai tab, and in Node tests.
(function (root) {
  const BASE = "https://claude.ai";
  const EN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const num = x => typeof x === "number" && isFinite(x);

  // Which organisation's usage? The one that can chat (a personal / team Claude plan); API-only orgs have no usage page. First match wins.
  function pickOrg(list) {
    if (!Array.isArray(list)) return null;
    const ok = list.filter(o => o && typeof o.uuid === "string" && o.uuid);
    const chat = ok.filter(o => Array.isArray(o.capabilities) && o.capabilities.includes("chat"));
    return (chat[0] || ok[0] || {}).uuid || null;
  }

  // resets_at (ISO 8601) -> the planner's { dow, hh, mm } in LOCAL time, rounded to the nearest minute ("11:59:59.9" is 12:00, not 11:59).
  function resetFromIso(iso) {
    const t = typeof iso === "string" ? Date.parse(iso) : NaN;
    if (!isFinite(t)) return null;
    const d = new Date(Math.round(t / 60000) * 60000);
    return { dow: d.getDay(), hh: d.getHours(), mm: d.getMinutes() };
  }
  const resetLabel = r => r ? `Resets ${EN_DAYS[r.dow]} ${r.hh % 12 || 12}:${String(r.mm).padStart(2, "0")} ${r.hh < 12 ? "AM" : "PM"}` : "";

  // five_hour -> { used (one decimal, 0-100), resetIso } or null when absent / nonsense. Never fails the weekly reading.
  function toSession(json) {
    const s = json && json.five_hour;
    if (!s || !num(s.utilization) || s.utilization < 0 || s.utilization > 1000) return null;
    const t = typeof s.resets_at === "string" ? Date.parse(s.resets_at) : NaN;
    return { used: Math.min(100, Math.round(s.utilization * 10) / 10), resetIso: isFinite(t) ? new Date(t).toISOString() : null };
  }

  // API JSON -> the same reading object parse.js produces ({ ok, period:"week", used, reset, resetAt, ... }).
  function toReading(json) {
    const w = json && json.seven_day;
    if (!w || !num(w.utilization)) return { ok: false, reason: "接口里没有每周用量（seven_day 为空），可能是账户类型没有每周限额", candidates: [], meters: 0, source: "api" };
    if (w.utilization < 0 || w.utilization > 1000) return { ok: false, reason: "接口返回的每周数字不合理：" + w.utilization, candidates: [], meters: 0, source: "api" };
    const used = Math.min(100, Math.round(w.utilization * 10) / 10);      // one decimal; the planner caps at 100
    const resetAt = resetFromIso(w.resets_at);
    return { ok: true, period: "week", used, label: "seven_day (api)", reset: resetLabel(resetAt), resetAt, resetIso: w.resets_at || null, session: toSession(json), candidates: [], meters: 1, source: "api" };
  }

  // Throws Error("http-401" | "http-403" | "http-5xx" | "not-json" | "no-org" | network error). Returns { reading, orgId }.
  async function fetchUsage(fetchFn, cachedOrg) {
    const getJson = async path => {
      const r = await fetchFn(BASE + path, { credentials: "include", cache: "no-store", headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error("http-" + r.status);
      try { return await r.json(); } catch (e) { throw new Error("not-json"); }   // e.g. a Cloudflare HTML challenge
    };
    const findOrg = async () => { const id = pickOrg(await getJson("/api/organizations")); if (!id) throw new Error("no-org"); return id; };
    let orgId = cachedOrg || await findOrg(), json;
    try { json = await getJson("/api/organizations/" + encodeURIComponent(orgId) + "/usage"); }
    catch (e) {
      if (!cachedOrg || !/^http-(?:403|404)$/.test(e.message)) throw e;    // the cached organisation id may be stale (account switched): look it up once more
      orgId = await findOrg(); json = await getJson("/api/organizations/" + encodeURIComponent(orgId) + "/usage");
    }
    return { reading: toReading(json), orgId };
  }

  root.CUP_usageApi = { pickOrg, toReading, toSession, resetFromIso, fetchUsage };
  if (typeof module !== "undefined") module.exports = root.CUP_usageApi;
})(typeof self !== "undefined" ? self : globalThis);
