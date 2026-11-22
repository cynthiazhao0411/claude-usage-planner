"use strict";
// Toolbar badge = what is left of today's budget, green / amber / red. Checked against fixed clocks (TZ=UTC) AND against the real planner (app.js calc + dayLevel) so the two can never disagree.
process.env.TZ = "UTC";
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "../..");
const { badge } = require(path.join(ROOT, "extension/budget.js"));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok && !detail ? "" : "\n      " + detail}`); };
const G = "#0f8a6d", A = "#d98a00", R = "#c42746";
const at = (iso, used, rs) => badge(used, rs, new Date(iso).getTime());   // 2026-11-23 is a Monday

// Hand-checked cases (Monday 00:00 reset; budgets 14,14,14,14,14,14,16). Colour by % of today's budget used: <=50 green, 51-70 yellow, >=71 red.
const M = "2026-11-23T10:00:00Z", W = "2026-11-25T12:00:00Z", S = "2026-11-29T12:00:00Z";
const exp = (name, iso, used, text, color, rs) => { const b = at(iso, used, rs); check(name, b.text === text && b.color === color, JSON.stringify(b)); };
exp("Mon, 0 used -> 14 green", M, 0, "14", G);
exp("Mon, 7 used (exactly 50%) -> 7 green", M, 7, "7", G);
exp("Mon, 8 used (57%) -> 6 yellow", M, 8, "6", A);
exp("Mon, 9 used (64%) -> 5 yellow", M, 9, "5", A);
exp("Mon, 9.8 used (exactly 70%) -> 4 yellow", M, 9.8, "4", A);
exp("Mon, 10 used (71%) -> 4 red", M, 10, "4", R);
exp("Mon, 14 used -> 0 red", M, 14, "0", R);
exp("Mon, 17 used -> -3 red (over)", M, 17, "-3", R);
exp("fraction: left 1.5 rounds DOWN -> 1 red", M, 12.5, "1", R);
exp("fraction: over 0.5 rounds UP -> -1 red", M, 14.5, "-1", R);
exp("Wed (cum 42), 30 used -> 12 green (dayUsed 2/14)", W, 30, "12", G);
exp("Wed, 35 used (dayUsed 7 = 50%) -> 7 green", W, 35, "7", G);
exp("Wed, 36 used (dayUsed 8) -> 6 yellow", W, 36, "6", A);
exp("Wed, 38 used (dayUsed 10 = 71%) -> 4 red", W, 38, "4", R);
exp("Day 7 (budget 16), 80 used (dayUsed 0) -> 20 green", S, 80, "20", G);
exp("Day 7, 92 used (dayUsed 8 of 16 = 50%) -> 8 green", S, 92, "8", G);
exp("Day 7, 93 used (dayUsed 9 = 56%) -> 7 yellow", S, 93, "7", A);
exp("Day 7, 95 used (dayUsed 11 = 69%) -> 5 yellow", S, 95, "5", A);
exp("Day 7, 96 used (dayUsed 12 = 75%) -> 4 red", S, 96, "4", R);
exp("Reset Thu 9:00: Thu 9:30 is day 1, 10 used -> 4 red", "2026-11-26T09:30:00Z", 10, "4", R, { dow: 4, hh: 9, mm: 0 });
exp("Reset Thu 9:00: Thu 8:30 is still day 7 of the old week -> 90 green", "2026-11-26T08:30:00Z", 10, "90", G, { dow: 4, hh: 9, mm: 0 });
exp("no reset known -> defaults to Monday 00:00", M, 5, "9", G, null);

// Parity with the real planner
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0]);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/json" }[path.extname(f)] || "text/plain" }); r.end(fs.readFileSync(f));
});
(async () => {
  await new Promise(r => srv.listen(0, r));
  const URL = "http://localhost:" + srv.address().port + "/index.html";
  const br = await chromium.launch();
  const times = ["2026-11-23T00:00:00Z", "2026-11-23T10:00:00Z", "2026-11-25T23:59:00Z", "2026-11-26T12:00:00Z", "2026-11-28T12:00:00Z", "2026-11-29T12:00:00Z", "2026-11-29T23:59:00Z"];
  const useds = [0, 7, 11, 13.9, 14, 20, 41, 42, 60, 84, 85, 97, 100];
  const rss = [{ dow: 1, hh: 0, mm: 0 }, { dow: 5, hh: 9, mm: 0 }];
  let n = 0, bad = [];
  for (const rs of rss) for (const iso of times) {
    const ctx = await br.newContext({ serviceWorkers: "block", timezoneId: "UTC" });
    await ctx.addInitScript(([iso]) => { const T = new Date(iso).getTime(), RD = Date; window.Date = class extends RD { constructor(...a) { if (a.length === 0) super(T); else super(...a); } static now() { return T; } }; }, [iso]);
    const page = await ctx.newPage(); await page.goto(URL);
    for (const u of useds) {
      const p = await page.evaluate(([u, rs]) => { S.used = u; S.dow = rs.dow; S.hh = rs.hh; S.mm = rs.mm; const c = calc(); return { left: c.left, lv: dayLevel(c) }; }, [u, rs]);
      const e = badge(u, rs, new Date(iso).getTime()); n++;
      const planText = p.left >= 0 ? String(Math.floor(Math.round(p.left * 1e6) / 1e6)) : "-" + Math.ceil(Math.round(-p.left * 1e6) / 1e6);
      if (e.text !== planText) bad.push(`${iso} rs=${JSON.stringify(rs)} used=${u}: badge ${e.text} vs planner ${planText}`);
    }
    await ctx.close();
  }
  check(`badge matches the planner's "今天还能用" in ${n} combinations`, bad.length === 0, bad.slice(0, 5).join("\n      "));
  await br.close(); srv.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
})();
