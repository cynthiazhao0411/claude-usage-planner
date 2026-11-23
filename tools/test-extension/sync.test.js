"use strict";
// End-to-end of the write path: real parse.js (in Chromium) -> real background.js + gist.js, with fake chrome.* and a fake GitHub Gist API.
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), vm = require("vm");
const F = require("./fixtures");
const EXT = path.join(__dirname, "../../extension");
const PARSE = fs.readFileSync(path.join(EXT, "parse.js"), "utf8");

// ---- fake GitHub
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };
const calls = [];
async function fakeFetch(url, opt = {}) {
  const m = (opt.method || "GET"), p = url.replace("https://api.github.com", "");
  calls.push({ m, p, body: opt.body });
  const res = (status, json) => ({ status, ok: status < 300, json: async () => json });
  if (m === "GET" && p.startsWith("/gists?")) return res(200, [{ id: gist.id, description: gist.description, files: gist.files }]);
  if (m === "GET" && p === "/gists/" + gist.id) return res(200, gist);
  if (m === "PATCH" && p === "/gists/" + gist.id) { Object.assign(gist.files["usage.json"], JSON.parse(opt.body).files["usage.json"]); return res(200, gist); }
  if (m === "POST" && p === "/gists") return res(201, { id: "NEW-GIST" });
  return res(404, {});
}
// ---- fake chrome
const store = {}; let listener, badgeText = "";
const chromeStub = {
  storage: { local: {
    get: async k => { const keys = typeof k === "string" ? [k] : k; const o = {}; keys.forEach(x => { if (x in store) o[x] = store[x]; }); return o; },
    set: async o => { Object.assign(store, o); }, remove: async ks => { ks.forEach(k => delete store[k]); } },
    onChanged: { addListener() {} } },
  action: { setBadgeText: ({ text }) => { badgeText = text; }, setBadgeBackgroundColor() {} },
  runtime: { onMessage: { addListener: f => { listener = f; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } }, tabs: { query: async () => [] }, scripting: { executeScript: async () => {} },
};
const ctx = vm.createContext({ chrome: chromeStub, fetch: fakeFetch, console, Date, Math, JSON, Promise, setTimeout, importScripts: (...fs_) => fs_.forEach(f => vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx)), self: null });
ctx.self = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync(path.join(EXT, "background.js"), "utf8"), ctx);
const send = m => new Promise(res => { listener({ type: "reading", ...m }, {}, res); });

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "\n      " + detail : ""}`); };
const writes = () => calls.filter(c => c.m !== "GET");
const used = () => JSON.parse(gist.files["usage.json"].content);

(async () => {
  const b = await chromium.launch(), pg = await b.newPage();
  const read = async key => { await pg.setContent(F[key]); await pg.addScriptTag({ content: PARSE }); return pg.evaluate(() => JSON.parse(JSON.stringify(window.CUP_parse(document)))); };
  store.token = "ghp_fake";

  // A. weekly 65 + session 30
  calls.length = 0; await send(await read("weekly65_session30"));
  let g = used();
  check("Weekly 65 + Session 30 -> Gist gets 65", g.used === 65, JSON.stringify(g));
  check("Existing Gist reused (found by description), no new Gist created", !calls.some(c => c.m === "POST") && store.gistId === "g123", calls.map(c => c.m + " " + c.p).join(" | "));
  check("Explicit field weekly_usage = 65 (legacy `used` mirrored)", g.weekly_usage === 65 && g.used === 65, JSON.stringify(g));
  check("Weekly reset 'Monday 12:00 AM' written to dow/hh/mm (1/0/0) + weekly_reset text", g.dow === 1 && g.hh === 0 && g.mm === 0 && g.weekly_reset === "Resets Monday 12:00 AM", JSON.stringify(g));
  const sent = JSON.parse(JSON.parse(writes()[0].body).files["usage.json"].content);
  check("No session data uploaded (payload keys are only weekly_usage/used/dow/hh/mm/ts/weekly_reset; no session text)", Object.keys(sent).sort().join() === "dow,hh,mm,ts,used,weekly_reset,weekly_usage" && !/session/i.test(writes()[0].body), JSON.stringify(sent));
  check("Weekly reset time kept in status", store.status.ok && store.status.reset === "Resets Monday 12:00 AM", store.status.reset);

  // B. same number again
  calls.length = 0; await send(await read("weekly65_session30"));
  check("Weekly unchanged (65 again) -> no request at all", calls.length === 0 && /没变/.test(store.status.msg), `${calls.length} requests, status="${store.status.msg}"`);
  check("Reset time still shown after an unchanged reading", store.status.reset === "Resets Monday 12:00 AM");

  // C. changed
  calls.length = 0; await send(await read("weekly66_session54"));
  check("Weekly changed 65 -> 66 -> Gist updated to 66", used().used === 66 && writes().length === 1 && badgeText === ctx.CUP_budget.badge(66, { dow: 1, hh: 0, mm: 0 }, Date.now()).text, `gist used=${used().used}, badge=${badgeText}`);

  // H. weekly history (temporary DB for the popup's real daily columns): one sample per CHANGE, current week only
  const hs = store.history || {};
  check("History: 65 then 66 recorded once each (the unchanged 65 added nothing), tagged with this week's start", Array.isArray(hs.samples) && hs.samples.map(x => x[1]).join() === "65,66" && hs.ws === ctx.CUP_budget.plan(66, { dow: 1, hh: 0, mm: 0 }, Date.now()).ws, JSON.stringify(hs));
  store.history = { ws: hs.ws - 7 * 864e5, samples: [[1, 90]] };   // pretend this is last week's history
  await send(await read("weekly66_session54"));
  check("History from another week is dropped when this week's first reading arrives", store.history.ws === hs.ws && store.history.samples.length === 1 && store.history.samples[0][1] === 66, JSON.stringify(store.history));

  // C2. weekly same, only reset changed -> written; relative reset text -> existing dow/hh/mm kept
  calls.length = 0; await send(await read("reset_fri"));
  check("Reset changed Mon 00:00 -> Fri 9:00 (weekly 65 unchanged) -> Gist updated", used().dow === 5 && used().hh === 9 && used().mm === 0 && used().weekly_usage === 65 && writes().length === 1, JSON.stringify(used()));
  calls.length = 0; await send(await read("reset_relative"));
  check("Relative reset ('in 2 days 4 hr') -> dow/hh/mm kept (Fri 9:00), no write for unchanged value", used().dow === 5 && used().hh === 9 && writes().length === 0, JSON.stringify(used()));
  calls.length = 0; await send(await read("weekly66_session54"));   // back to Monday for the following cases
  check("Reset back to Monday 00:00 with weekly 66", used().dow === 1 && used().weekly_usage === 66 && used().used === 66, JSON.stringify(used()));

  // C3. an old-format Gist ({used,dow,hh,mm,ts} + a stray session key) is upgraded in place, planner fields kept, session key dropped
  gist.files["usage.json"].content = JSON.stringify({ used: 12, dow: 3, hh: 5, mm: 30, ts: 5, current_session: 30, custom: "keep-me" });
  calls.length = 0; await send(await read("reset_relative"));
  const up = used();
  check("Old-format Gist upgraded in place (same Gist id, no POST), unknown field kept, session key dropped, reset kept (relative text)",
    up.weekly_usage === 65 && up.used === 65 && up.dow === 3 && up.hh === 5 && up.mm === 30 && up.custom === "keep-me" && !("current_session" in up) && !calls.some(c => c.m === "POST"), JSON.stringify(up));
  gist.files["usage.json"].content = JSON.stringify({ weekly_usage: 66, used: 66, dow: 1, hh: 0, mm: 0, ts: 9 });
  await send(await read("weekly66_session54"));   // restore state for the next cases

  // D. unrecognisable
  const snapshot = JSON.stringify(gist.files), keep = store.lastSent;
  for (const key of ["no_weekly", "unlabelled_weekly", "storage_only", "conflicting_weekly", "allmodels_no_heading", "session_only", "not_week"]) {
    calls.length = 0; await send(await read(key));
    check(`Unrecognisable weekly (${key}) -> nothing written`, calls.length === 0 && JSON.stringify(gist.files) === snapshot && store.lastSent === keep && badgeText === "?", `requests=${calls.length}, badge=${badgeText}, msg="${store.status.msg}"`);
  }

  // E. storage 80 elsewhere, weekly 65 -> normal update to 65 (not 80)
  calls.length = 0; await send(await read("storage80"));
  check("Storage 80% elsewhere -> reads 65 (not 80)", used().weekly_usage === 65 && used().used !== 80, `gist weekly_usage=${used().weekly_usage}`);

  // F. a non-weekly "ok" must be refused by the background safety net
  calls.length = 0; await send({ ok: true, used: 30, label: "Current session 30% used", reset: "", candidates: [] });
  check("Reading not marked weekly is refused even if ok:true", calls.length === 0 && used().weekly_usage === 65);

  // F2. stored diagnostics never carry session text
  await send(await read("weekly65_session30"));
  check("Stored status/diagnostics contain no session text", !/session/i.test(JSON.stringify(store.status)), JSON.stringify(store.status.candidates));

  // G. no token
  delete store.token; calls.length = 0; await send(await read("weekly66_session54"));
  check("No token -> nothing sent", calls.length === 0 && /令牌/.test(store.status.msg));

  await b.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall sync cases passed"); process.exit(failed ? 1 : 0);
})();
