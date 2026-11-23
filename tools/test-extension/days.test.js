"use strict";
// Real per-day usage from the weekly history (extension/budget.js days()). Pure, fixed clock, TZ=UTC. Week starts Mon 2026-11-23 00:00 (budgets 14 x6, 16).
process.env.TZ = "UTC";
const path = require("path");
const { plan, days } = require(path.join(__dirname, "../../extension/budget.js"));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok && !detail ? "" : "\n      " + detail}`); };
const T = iso => new Date(iso).getTime(), WS = T("2026-11-23T00:00:00Z");
const run = (nowIso, samples, used, ws = WS) => { const now = T(nowIso), p = plan(used, null, now); return { p, d: days({ ws, samples: samples.map(([i, u]) => [T(i), u]) }, p) }; };

// 1. Monday overspent: 20 of 14 on Monday, Tuesday 8 more
let r = run("2026-11-24T12:00:00Z", [["2026-11-23T10:00:00Z", 12], ["2026-11-23T20:00:00Z", 20], ["2026-11-24T09:00:00Z", 28]], 28);
let [mo, tu, we] = r.d;
check("Mon used 20 of 14 -> data, u=20, bal=+6 (over 6), red, no debt in", mo.state === "data" && mo.u === 20 && mo.bal === 6 && mo.level === 2 && mo.debtIn === 0, JSON.stringify(mo));
check("Tue: debt of 6 from Monday at the bottom, own use 8, bal=0 (just used up)", tu.state === "data" && tu.u === 8 && tu.debtIn === 6 && tu.bal === 0 && tu.today === true, JSON.stringify(tu));
check("Wed is still in the future", we.state === "future", JSON.stringify(we));

// 2. under budget: 'left over'
r = run("2026-11-25T12:00:00Z", [["2026-11-23T10:00:00Z", 10], ["2026-11-24T10:00:00Z", 12]], 12);
check("Mon used 10 of 14 -> bal=-4 (4 left); 10/14 = 71% of the day -> red by the 50/70 rule", r.d[0].u === 10 && r.d[0].bal === -4 && r.d[0].level === 2, JSON.stringify(r.d[0]));   // 10/14 = 71% -> red by the 50/70 rule
check("Tue used 2 more (cum 28): bal=-16, level green, no debt", r.d[1].u === 2 && r.d[1].bal === -16 && r.d[1].level === 0 && r.d[1].debtIn === 0, JSON.stringify(r.d[1]));
check("Wed (today, 12:00 used 12 still) u=0, bal=-30", r.d[2].today && r.d[2].u === 0 && r.d[2].bal === -30, JSON.stringify(r.d[2]));

// 3. savings cover a heavy day: Mon 4, Tue 20 (over its own 14) but cumulative 24 <= 28
r = run("2026-11-25T08:00:00Z", [["2026-11-23T10:00:00Z", 4], ["2026-11-24T10:00:00Z", 24]], 24);
check("Tue used 20 > 14 but Monday's savings cover it: bal=-4, no debt passed on to Wed", r.d[1].u === 20 && r.d[1].bal === -4 && r.d[2].debtIn === 0, JSON.stringify([r.d[1], r.d[2]]));

// 4. nothing known before the first sample: Thursday start
r = run("2026-11-26T15:00:00Z", [["2026-11-26T10:00:00Z", 50]], 52);
check("first sample on Thu: Mon-Wed 'none'", r.d.slice(0, 3).every(x => x.state === "none"), JSON.stringify(r.d.slice(0, 3).map(x => x.state)));
check("Thu counted from the first sample (partial): used 2, bal = 52-56 = -4", r.d[3].state === "data" && r.d[3].partial === true && r.d[3].u === 2 && r.d[3].bal === -4, JSON.stringify(r.d[3]));
check("Fri.. future", r.d.slice(4).every(x => x.state === "future"));

// 5. first sample on Monday counts from the known 0 at the reset moment
r = run("2026-11-23T18:00:00Z", [["2026-11-23T17:00:00Z", 6]], 6);
check("first sample Mon 17:00 = 6 -> Monday u=6, not partial (week starts at 0)", r.d[0].u === 6 && r.d[0].partial === false, JSON.stringify(r.d[0]));

// 6. gap days (extension off): usage is booked on the day it was seen; the gap day shows 0
r = run("2026-11-26T12:00:00Z", [["2026-11-23T10:00:00Z", 10], ["2026-11-26T09:00:00Z", 40]], 40);
check("Tue/Wed had no reading: u=0 for both, Thu gets the +30 (booked when seen), bal Thu = 40-56 = -16", r.d[1].u === 0 && r.d[2].u === 0 && r.d[3].u === 30 && r.d[3].bal === -16, JSON.stringify(r.d.slice(1, 4).map(x => [x.u, x.bal])));

// 7. stale history (other week) is ignored; live reading alone makes a partial today
r = run("2026-11-24T12:00:00Z", [["2026-11-10T10:00:00Z", 90]], 5, T("2026-11-16T00:00:00Z"));
check("history of another week is ignored: Mon 'none', Tue partial with u=0", r.d[0].state === "none" && r.d[1].state === "data" && r.d[1].partial && r.d[1].u === 0, JSON.stringify(r.d.slice(0, 2)));
// 8. no history object at all
const p8 = plan(33, null, T("2026-11-24T12:00:00Z")), d8 = days(null, p8);
check("null history does not crash; today shows the live reading as partial", d8[1].state === "data" && d8[1].partial && d8.length === 7);
// 9. day 7 budget 16
r = run("2026-11-29T20:00:00Z", [["2026-11-28T20:00:00Z", 80], ["2026-11-29T10:00:00Z", 92]], 96);
check("Sun (budget 16): used 16 since Sat night -> u=16, bal = 96-100 = -4", r.d[6].b === 16 && r.d[6].u === 16 && r.d[6].bal === -4, JSON.stringify(r.d[6]));
console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
