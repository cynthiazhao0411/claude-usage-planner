"use strict";
// Daily budget = 14/14/14/14/14/14/16 (days 1-6 rounded DOWN to whole %, day 7 gets the 2% bonus). Real planner in real Chromium, clock and timezone fixed, no network.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "../..");
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0]);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/json" }[path.extname(f)] || "text/plain" });
  r.end(fs.readFileSync(f));
});
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok && !detail ? "" : "\n      " + detail}`); };

(async () => {
  await new Promise(r => srv.listen(0, r));
  const URL = "http://localhost:" + srv.address().port + "/index.html";
  const b = await chromium.launch();
  // Weekly reset Monday 00:00 (default) unless a case says otherwise. 2026-11-23 is a Monday. Timezone UTC.
  async function open(iso, state, o = {}) {
    const ctx = await b.newContext({ serviceWorkers: "block", timezoneId: "UTC", viewport: o.viewport || { width: 1280, height: 720 } });
    await ctx.addInitScript(([iso, st]) => {
      const T = new Date(iso).getTime(), RD = Date;
      window.Date = class extends RD { constructor(...a) { if (a.length === 0) super(T); else super(...a); } static now() { return T; } };
      localStorage.setItem("cup.v2", JSON.stringify(st));
    }, [iso, { dow: 1, hh: 0, mm: 0, ts: 0, seen: { x: 1 }, ...state }]);
    const page = await ctx.newPage(); await page.goto(URL + (o.mini ? "?mini" : "")); await page.waitForTimeout(300);
    const v = {
      calc: await page.evaluate(() => { const c = calc(); return { daily: c.daily, B: c.B, bonus: c.bonus, before: c.before, cum: c.cum, left: c.left, dayUsed: c.dayUsed, idx: c.idx }; }),
      left: await page.locator("#left").textContent(), pillText: await page.locator("#pill").textContent(), mode: await page.evaluate(() => document.documentElement.dataset.mode), label: await page.locator(".gc .t").textContent(), head: await page.locator("#head").textContent(),
      msg: await page.locator("#msg").textContent(), wkl: await page.locator("#wkl").textContent(), wkused: await page.locator("#wkused").textContent(),
      pill: await page.locator("#pill").getAttribute("title"), bonusVisible: await page.locator("#bonus").isVisible(), bonusText: await page.locator("#bonus").textContent(), cols: await page.locator("#cols").innerText(),
      ls: await page.evaluate(() => JSON.parse(localStorage.getItem("cup.v2"))), page, ctx,
    };
    return v;
  }
  const done = v => v.ctx.close();

  // 1. Monday: 14 for days 1-6, 16 on day 7, total exactly 100, no decimals in any budget text
  let v = await open("2026-11-23T10:00:00Z", { used: 0 });
  check("budgets are exactly 14/14/14/14/14/14/16", JSON.stringify(v.calc.B) === "[14,14,14,14,14,14,16]" && v.calc.bonus === 2, JSON.stringify(v.calc.B));
  check("the 7 days add up to exactly 100%", v.calc.B.reduce((a, c) => a + c, 0) === 100);
  check("days 1-6 are 14% each (and cumulative budget of days 1-6 tops out at 84)", v.calc.B.slice(0, 6).every(x => x === 14) && v.calc.B.slice(0, 6).reduce((a, c) => a + c, 0) === 84);
  check("Mon used 0: today 14, left 14, dayUsed 0, shown '14%' / 今天还能用", v.calc.daily === 14 && v.calc.left === 14 && v.calc.dayUsed === 0 && v.left === "14%" && v.label === "今天还能用", `${v.left} ${v.label}`);
  const budgetText = [v.head, v.pill, v.msg, v.cols, v.left].join(" | ");
  check("no decimal (14.3 etc.) in any budget text", !/\d\.\d/.test(budgetText), budgetText);
  check("head says 每天固定 14%", v.head === "本周第 1 天，每天固定 14%。", v.head);
  check("column labels: 14 x6 then 16", JSON.stringify(v.cols.split("\n").filter(x => /^\d+$/.test(x))) === JSON.stringify(["14","14","14","14","14","14","16"]), v.cols.replace(/\n/g, " "));
  check("no bonus message before day 7", !v.bonusVisible, v.bonusText);
  await done(v);

  // 1b. Days 1-6: cumulative budget is 14,28,...,84; the bonus is never in it
  const days = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28"];
  const cums = [];
  for (let i = 0; i < 6; i++) { const x = await open(days[i] + "T12:00:00Z", { used: 0 }); cums.push(x.calc.cum); if (x.bonusVisible) cums.push("bonus shown on day " + (i + 1)); await done(x); }
  check("cumulative budget day 1..6 = 14,28,42,56,70,84 (max 84), no bonus message on any of them", JSON.stringify(cums) === "[14,28,42,56,70,84]", JSON.stringify(cums));
  v = await open("2026-11-28T12:00:00Z", { used: 85 });
  check("Sat (day 6) used 85: over by 1 -> day-7 bonus cannot be spent early", v.calc.left === -1 && v.label === "今天已超" && v.left === "1%", `${JSON.stringify(v.calc)} ${v.left}`);
  await done(v);

  // 2. Tuesday: cumulative 28, used 20 -> left 8, today's part used = 6 (20 - 14)
  v = await open("2026-11-24T12:00:00Z", { used: 20 });
  check("Tue used 20: cum 28, left 8, dayUsed 6, idx 1", v.calc.cum === 28 && v.calc.left === 8 && v.calc.dayUsed === 6 && v.calc.idx === 1, JSON.stringify(v.calc));
  check("Tue gauge shows 8%", v.left === "8%", v.left);
  await done(v);

  // 3. Underspent earlier days: today's used part is 0, left includes carry-over (Wed, used 5 -> 42-5=37)
  v = await open("2026-11-25T12:00:00Z", { used: 5 });
  check("Wed used 5: dayUsed 0 (never negative), left 37 (carry-over)", v.calc.dayUsed === 0 && v.calc.left === 37, JSON.stringify(v.calc));
  await done(v);

  // 4. Day 7: 14 base + 2 bonus = 16, cumulative 100, positive message shown
  v = await open("2026-11-29T12:00:00Z", { used: 90 });
  check("Sun (day 7): today 16, before 84, cum 100, left 10", v.calc.daily === 16 && v.calc.before === 84 && v.calc.cum === 100 && v.calc.left === 10 && v.left === "10%", JSON.stringify(v.calc));
  check("day 7 shows the bonus message exactly", v.bonusVisible && v.bonusText === "恭喜你坚持到最后一天！奖励 2% 额度。", `${v.bonusVisible} ${v.bonusText}`);
  check("day 7 head explains 16 = 14 + 2", v.head === "本周第 7 天，今天 16%（基础 14% + 奖励 2%）。", v.head);
  check("day 7 text has no decimals", !/\d\.\d/.test([v.head, v.pill, v.msg, v.cols, v.left, v.bonusText].join(" ")));
  await done(v);
  v = await open("2026-11-29T12:00:00Z", { used: 99 });
  check("Sun used 99 -> left 1 (not over: the bonus is available on day 7)", v.calc.left === 1 && v.left === "1%" && v.label === "今天还能用", `${v.left} ${v.label}`);
  await done(v);
  v = await open("2026-11-29T12:00:00Z", { used: 100 });
  check("Sun used 100 -> left 0, exactly the whole week", v.calc.left === 0 && v.left === "0%" && v.label === "今天还能用", `${v.left} ${v.label}`);
  await done(v);
  v = await open("2026-11-29T12:00:00Z", { used: 84 });
  check("Sun dayUsed counts from 84: used 84 -> dayUsed 0, left 16", v.calc.dayUsed === 0 && v.calc.left === 16, JSON.stringify(v.calc));
  await done(v);

  // 4b. Bonus message also shows in the small popup (mini) and the medium window, and only once
  v = await open("2026-11-29T12:00:00Z", { used: 80 }, { mini: true, viewport: { width: 396, height: 529 } });
  check("mini popup, day 7: bonus message visible with the exact text", v.mode === "mini" && v.bonusVisible && v.bonusText === "恭喜你坚持到最后一天！奖励 2% 额度。", `${v.mode} ${v.bonusVisible} ${v.bonusText}`);
  check("mini popup, day 7, used 80: 20% left and the pill is green '宽松，放心用' (not 快到今日线了)", v.left === "20%" && v.pillText === "宽松，放心用", `${v.left} ${v.pillText}`);
  await done(v);
  v = await open("2026-11-29T12:00:00Z", { used: 80 }, { viewport: { width: 700, height: 500 } });
  check("medium window, day 7: bonus message visible", v.mode === "medium" && v.bonusVisible, `${v.mode} ${v.bonusVisible}`);
  check("exactly one bonus element on the page", await v.page.locator("#bonus").count() === 1);
  await done(v);
  v = await open("2026-11-28T12:00:00Z", { used: 60 }, { mini: true, viewport: { width: 396, height: 529 } });
  check("mini popup, day 6: no bonus message", !v.bonusVisible, v.bonusText);
  await done(v);

  // 4c. Traffic light is judged against TODAY'S budget: amber from 80% of today's slice, red when it is used up
  const lvl = async (iso, used) => { const x = await open(iso, { used }); const r = `${x.pillText}|${x.left}`; await done(x); return r; };
  const G = "宽松，放心用", A = "快到今日线了", R = "已超计划";
  const cases = [
    ["Mon used 11 (79% of 14)", "2026-11-23T10:00:00Z", 11, G + "|3%"],
    ["Mon used 11.2 (exactly 80%)", "2026-11-23T10:00:00Z", 11.2, A + "|2%"],
    ["Mon used 14 (budget used up)", "2026-11-23T10:00:00Z", 14, R + "|0%"],
    ["Thu (day 4) used 46: 4 of today's 14 used", "2026-11-26T12:00:00Z", 46, G + "|10%"],
    ["Thu (day 4) used 54: 12 of today's 14 used", "2026-11-26T12:00:00Z", 54, A + "|2%"],
    ["Sun (day 7) used 80: 20% left (more than a whole day's 16)", "2026-11-29T12:00:00Z", 80, G + "|20%"],
    ["Sun (day 7) used 96 (12.0 of 16 used)", "2026-11-29T12:00:00Z", 96, G + "|4%"],
    ["Sun (day 7) used 97 (13 of 16 used = 81%)", "2026-11-29T12:00:00Z", 97, A + "|3%"],
    ["Sun (day 7) used 100 (everything used)", "2026-11-29T12:00:00Z", 100, R + "|0%"],
  ];
  for (const [name, iso, used, want] of cases) { const got = await lvl(iso, used); check("level: " + name + " -> " + want, got === want, got); }

  // 5. Display rounding never inflates what is left, never hides what is over
  v = await open("2026-11-23T10:00:00Z", { used: 12.04 });
  check("left 1.96 is shown as 1% (rounded down, not 2%)", v.left === "1%" && v.msg.includes("还剩 1%"), `${v.left} | ${v.msg}`);
  await done(v);
  v = await open("2026-11-23T10:00:00Z", { used: 14.2 });
  check("over by 0.2 is shown as 已超 1% (rounded up)", v.label === "今天已超" && v.left === "1%" && v.msg.includes("已超出 1%"), `${v.left} | ${v.msg}`);
  await done(v);
  v = await open("2026-11-23T10:00:00Z", { used: 12 });
  check("exact integers stay exact: left 2 -> '2%' (no float drift)", v.left === "2%", v.left);
  await done(v);

  // 6. Weekly Usage and weekly reset logic unchanged
  v = await open("2026-11-23T10:00:00Z", { used: 12.5 });
  check("Weekly Usage display unchanged ('本周已用 12.5%')", v.wkused === "本周已用 12.5%", v.wkused);
  await done(v);
  v = await open("2026-11-26T06:00:00Z", { used: 10, dow: 3, hh: 5, mm: 30 });   // Thu 06:00, reset Wed 05:30 -> day 2 of the week
  check("reset Wed 05:30: Thu 06:00 is week day 2", v.calc.idx === 1 && v.calc.cum === 28, JSON.stringify(v.calc));
  await done(v);
  v = await open("2026-11-25T05:00:00Z", { used: 10, dow: 3, hh: 5, mm: 30 });   // Wed 05:00, before this week's reset -> last day of previous week
  check("reset Wed 05:30: Wed 05:00 is still day 7 of the previous week (bonus applies there)", v.calc.idx === 6 && v.calc.cum === 100 && v.bonusVisible, JSON.stringify(v.calc));
  await done(v);
  check("planner data in localStorage kept (seen.x still there)", v.ls.seen && v.ls.seen.x === 1);

  // 7. Weights still work: base rounds DOWN per day, the dropped remainder goes to day 7 only, total stays 100
  v = await open("2026-11-23T10:00:00Z", { used: 0 });
  const w = await v.page.evaluate(() => { WEIGHTS[0] = 2; const c = calc(); WEIGHTS[0] = 1; return { B: c.B, bonus: c.bonus, tot: c.tot }; });
  check("weights [2,1,1,1,1,1,1]: B=[25,12,12,12,12,12,15] (bonus 3 on day 7), sum 100", JSON.stringify(w.B) === "[25,12,12,12,12,12,15]" && w.bonus === 3 && w.B.reduce((a, c) => a + c, 0) === 100, JSON.stringify(w));
  await done(v);

  await b.close(); srv.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall budget cases passed"); process.exit(failed ? 1 : 0);
})();
