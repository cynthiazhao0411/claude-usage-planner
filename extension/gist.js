"use strict";
// Writes the weekly usage into the same private Gist the planner syncs through (description + file name must match app.js).
// Gist format (usage.json):
//   weekly_usage  weekly % used (the explicit field)        used  same number, kept as a legacy mirror so older planner copies still read it
//   dow/hh/mm     weekly reset (0 = Sunday, local time)     weekly_reset  the reset text shown on the page (informational)
//   ts            time of the last change (newest wins)
//   session_usage 5-hour session % used (1.8.0)              session_reset  ISO time the 5-hour window resets (null = unknown)
//   session_at    when that session number was read
// Existing fields are preserved. Only a clearly validated weekly reading is ever written; the session rides along with it and is
// left untouched when a reading carries none.
(function (root) {
  const GDESC = "claude-usage-planner-sync", GFILE = "usage.json";

  async function pushWeekly(fetchFn, token, gistId, used, now, reset, session) {
    if (!token) throw new Error("no-token");
    if (typeof used !== "number" || !isFinite(used) || used < 0 || used > 100) throw new Error("bad-value");
    used = Math.round(used * 100) / 100;
    const gh = (path, opt = {}) => fetchFn("https://api.github.com" + path, { ...opt, headers: {
      Accept: "application/vnd.github+json", Authorization: "Bearer " + token, "Content-Type": "application/json" } });
    const fail = r => { throw new Error("http-" + r.status); };

    let id = gistId, cur = null;
    if (id) {
      const r = await gh("/gists/" + id);
      if (r.status === 404) id = "";               // gist was deleted: look again / recreate
      else if (!r.ok) fail(r);
      else { const f = (await r.json()).files[GFILE]; try { cur = f && JSON.parse(f.content); } catch (e) { cur = null; } }
    }
    if (!id) {
      const r = await gh("/gists?per_page=100"); if (!r.ok) fail(r);
      const found = (await r.json()).find(g => g.description === GDESC && g.files && g.files[GFILE]);
      if (found) {
        id = found.id;
        const g = await gh("/gists/" + id); if (!g.ok) fail(g);
        try { cur = JSON.parse((await g.json()).files[GFILE].content); } catch (e) { cur = null; }
      }
    }
    const next = { dow: 1, hh: 0, mm: 0, ...(cur || {}), weekly_usage: used, used, ts: now };
    if (reset && reset.text) next.weekly_reset = reset.text;
    if (reset && reset.at) { next.dow = reset.at.dow; next.hh = reset.at.hh; next.mm = reset.at.mm; }   // only an absolute, parsed reset overrides
    for (const k of Object.keys(next)) if (/session/i.test(k) && !/^session_(usage|reset|at)$/.test(k)) delete next[k];   // stray keys from old files
    if (session && typeof session.used === "number" && isFinite(session.used)) {
      next.session_usage = Math.min(100, Math.max(0, Math.round(session.used * 10) / 10));
      next.session_reset = session.resetIso || null;
      next.session_at = now;
    }
    const body = JSON.stringify({ files: { [GFILE]: { content: JSON.stringify(next) } } });
    if (id) { const r = await gh("/gists/" + id, { method: "PATCH", body }); if (!r.ok) fail(r); }
    else {
      const r = await gh("/gists", { method: "POST", body: JSON.stringify({ description: GDESC, public: false, files: { [GFILE]: { content: JSON.stringify(next) } } }) });
      if (!r.ok) fail(r);
      id = (await r.json()).id;
    }
    return id;
  }

  root.CUP_gist = { pushWeekly };
  if (typeof module !== "undefined") module.exports = root.CUP_gist;
})(typeof self !== "undefined" ? self : globalThis);
