"use strict";
// usage-api.js (pure): API JSON -> weekly reading, organisation choice, request flow. No browser, no network.
const path = require("path");
const API = require(path.resolve(__dirname, "../../extension/usage-api.js"));
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };

// ---- pickOrg
check("O1 prefers the organisation that can chat", API.pickOrg([{ uuid: "api-only", capabilities: ["api"] }, { uuid: "me", capabilities: ["chat", "claude_pro"] }]) === "me");
check("O2 no capabilities info -> first organisation", API.pickOrg([{ uuid: "a" }, { uuid: "b" }]) === "a");
check("O3 junk -> null", API.pickOrg(null) === null && API.pickOrg([]) === null && API.pickOrg([{ name: "x" }]) === null && API.pickOrg({ uuid: "x" }) === null);

// ---- toReading
const iso = "2026-11-24T05:59:59.600000+00:00";
let r = API.toReading({ five_hour: { utilization: 31, resets_at: "2026-11-22T23:00:00Z" }, seven_day: { utilization: 88.44, resets_at: iso } });
const d = new Date(Math.round(Date.parse(iso) / 60000) * 60000);
check("R1 weekly used = seven_day.utilization (one decimal), period week, ok", r.ok && r.period === "week" && r.used === 88.4 && r.source === "api", JSON.stringify(r));
check("R2 reset moment -> local { dow, hh, mm }, rounded to the nearest minute (05:59:59.6 is 06:00 UTC)", r.resetAt && r.resetAt.dow === d.getDay() && r.resetAt.hh === d.getHours() && r.resetAt.mm === d.getMinutes(), JSON.stringify(r.resetAt));
check("R3 reset text is the English 'Resets <day> h:mm AM/PM' the popup / Gist already use", /^Resets (Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day \d{1,2}:\d{2} (AM|PM)$/.test(r.reset), r.reset);
check("R4 five_hour rides along as reading.session { used 31, resetIso } and does not change the weekly number", r.used === 88.4 && r.session && r.session.used === 31 && r.session.resetIso === "2026-11-22T23:00:00.000Z", JSON.stringify(r));
check("R4b session absent / junk -> null, weekly still ok", [{}, { five_hour: null }, { five_hour: { utilization: "5" } }, { five_hour: { utilization: -1 } }].every(x => { const y = API.toReading({ ...x, seven_day: { utilization: 10 } }); return y.ok && y.session === null; }));
check("R4c session over 100 capped, bad reset -> resetIso null", (x => x.used === 100 && x.resetIso === null)(API.toSession({ five_hour: { utilization: 130, resets_at: "soon" } })));
r = API.toReading({ seven_day: { utilization: 0, resets_at: null } });
check("R5 0% with no reset time is a valid reading (resetAt null)", r.ok && r.used === 0 && r.resetAt === null && r.reset === "");
check("R6 seven_day missing / null / no number -> not ok, with a reason", [undefined, {}, { seven_day: null }, { seven_day: {} }, { seven_day: { utilization: "12" } }].every(j => { const x = API.toReading(j); return x.ok === false && /seven_day/.test(x.reason); }));
check("R7 over 100 is capped at 100 (planner range); nonsense is rejected", API.toReading({ seven_day: { utilization: 104.2 } }).used === 100 && !API.toReading({ seven_day: { utilization: -3 } }).ok && !API.toReading({ seven_day: { utilization: 5000 } }).ok);
check("R8 bad reset timestamp -> resetAt null, reading still ok", (x => x.ok && x.resetAt === null)(API.toReading({ seven_day: { utilization: 10, resets_at: "soon" } })));

// ---- fetchUsage with a fake fetch
const mk = routes => { const calls = []; const f = async (url, opt) => { calls.push(url.replace("https://claude.ai", "")); const h = routes[url.replace("https://claude.ai", "")]; const x = typeof h === "function" ? h() : h; if (x instanceof Error) throw x;
  return { ok: x.status >= 200 && x.status < 300, status: x.status, json: async () => { if (x.html) throw new SyntaxError("Unexpected token <"); return x.body; } }; }; f.calls = calls; return f; };
(async () => {
  const U = { seven_day: { utilization: 42, resets_at: iso } };
  let f = mk({ "/api/organizations": { status: 200, body: [{ uuid: "org1", capabilities: ["chat"] }] }, "/api/organizations/org1/usage": { status: 200, body: U } });
  let o = await API.fetchUsage(f, null);
  check("F1 first run: looks up the organisation, then reads usage; returns reading + orgId", o.orgId === "org1" && o.reading.ok && o.reading.used === 42 && f.calls.join() === "/api/organizations,/api/organizations/org1/usage", f.calls.join());
  f = mk({ "/api/organizations/org1/usage": { status: 200, body: U } }); o = await API.fetchUsage(f, "org1");
  check("F2 cached organisation: ONE request only", o.reading.ok && f.calls.length === 1, f.calls.join());
  f = mk({ "/api/organizations/old/usage": { status: 404, body: {} }, "/api/organizations": { status: 200, body: [{ uuid: "new", capabilities: ["chat"] }] }, "/api/organizations/new/usage": { status: 200, body: U } }); o = await API.fetchUsage(f, "old");
  check("F3 stale cached organisation (404) -> looked up again once, then works", o.orgId === "new" && o.reading.ok && f.calls.length === 3, f.calls.join());
  f = mk({ "/api/organizations": { status: 401, body: {} } });
  check("F4 not signed in (401) -> throws http-401", await API.fetchUsage(f, null).then(() => false, e => e.message === "http-401"));
  f = mk({ "/api/organizations": { status: 403, body: {} } });
  check("F5 blocked (403) -> throws http-403", await API.fetchUsage(f, null).then(() => false, e => e.message === "http-403"));
  f = mk({ "/api/organizations": { status: 200, html: true } });
  check("F6 an HTML page instead of JSON (security check) -> throws not-json", await API.fetchUsage(f, null).then(() => false, e => e.message === "not-json"));
  f = mk({ "/api/organizations": { status: 200, body: [] } });
  check("F7 no organisation in the answer -> throws no-org", await API.fetchUsage(f, null).then(() => false, e => e.message === "no-org"));
  f = mk({ "/api/organizations": new TypeError("Failed to fetch") });
  check("F8 network error is passed on", await API.fetchUsage(f, null).then(() => false, e => /Failed to fetch/.test(e.message)));
  f = mk({ "/api/organizations/org1/usage": { status: 500, body: {} } });
  check("F9 server error with a cached organisation -> throws http-500 (no pointless re-lookup)", await API.fetchUsage(f, "org1").then(() => false, e => e.message === "http-500") && f.calls.length === 1);
  const seen = []; const g = async (u, opt) => { seen.push(opt); return { ok: true, status: 200, json: async () => (/usage$/.test(u) ? U : [{ uuid: "o" }]) }; };
  await API.fetchUsage(g, null);
  check("F10 requests send the browser's sign-in (credentials include) and are never cached", seen.every(x => x.credentials === "include" && x.cache === "no-store"));
  console.log(failed ? `\n${failed} FAILED` : "\nall usage-api cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
