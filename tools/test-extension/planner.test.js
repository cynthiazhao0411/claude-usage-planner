"use strict";
// Planner (app.js, unchanged UI) reading/writing the Gist. Real planner served on localhost, real Chromium, fake GitHub API (no real network).
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path");
const ROOT = path.resolve(__dirname, "../..");
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0]);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  const ext = path.extname(f); r.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/json" }[ext] || "text/plain" });
  r.end(fs.readFileSync(f));
});
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: "" } } };
const setGist = o => { gist.files["usage.json"].content = JSON.stringify(o); };
const getGist = () => JSON.parse(gist.files["usage.json"].content);
const calls = [];
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "\n      " + detail : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => srv.listen(0, r));
  const URL = "http://localhost:" + srv.address().port + "/index.html";
  const b = await chromium.launch();
  const ctx = await b.newContext({ serviceWorkers: "block" });
  await ctx.route("https://api.github.com/**", async r => {
    const q = r.request(), m = q.method(), p = new URL_(q.url()).pathname;
    calls.push(m + " " + p);
    const j = (s, x) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(x) });
    if (m === "GET" && p === "/gists") return j(200, [gist]);
    if (m === "GET") return j(200, gist);
    if (m === "PATCH") { Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  // Existing user state: planner data in localStorage (extra fields = snapshot / advice history), token and Gist id already saved.
  const existing = { used: 20, dow: 1, hh: 0, mm: 0, ts: 1000, snap: { day: "x", used: 5 }, seen: { keep: 1 }, last: null, compact: false };
  await ctx.addInitScript(([e]) => { if (!localStorage.getItem("cup.v2")) { localStorage.setItem("cup.v2", JSON.stringify(e)); localStorage.setItem("cup.tok", "ghp_fake"); localStorage.setItem("cup.gist", "g123"); } }, [existing]);
  const page = await ctx.newPage();
  const txt = () => page.locator("#wkused").textContent();
  const focus = async () => { await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await sleep(500); };
  const LS = () => page.evaluate(() => JSON.parse(localStorage.getItem("cup.v2")));

  // 1. old-format Gist (what the existing Gist looks like today)
  setGist({ used: 40, dow: 3, hh: 5, mm: 30, ts: Date.now() });
  await page.goto(URL); await sleep(1200);
  check("Old-format Gist {used:40} still read -> '本周已用 40%'", (await txt()) === "本周已用 40%", await txt());
  check("Reset settings from Gist applied (Wed 05:30)", (await page.inputValue("#dow")) === "3" && (await page.inputValue("#hh")) === "5" && (await page.inputValue("#mm")) === "30");
  let ls = await LS();
  check("Existing planner data kept (snap/seen not wiped)", ls.seen && ls.seen.keep === 1 && ls.snap && ls.snap.used === 5, JSON.stringify({ seen: ls.seen, snap: ls.snap }));

  // 2. new format, weekly_usage changes -> planner updates (focus-triggered poll)
  setGist({ weekly_usage: 55, used: 55, dow: 1, hh: 0, mm: 0, ts: Date.now() + 10, weekly_reset: "Resets Monday 12:00 AM" });
  await focus();
  check("New format weekly_usage=55 -> '本周已用 55%'", (await txt()) === "本周已用 55%", await txt());
  check("Sync status shows poll time + data time (for comparing with the extension popup)", /已同步 \d\d:\d\d · 数据时间 \d\d:\d\d:\d\d/.test(await page.locator("#syncst").textContent()), await page.locator("#syncst").textContent());
  check("Weekly reset Monday 00:00 applied to planner (dow=1 hh=0 mm=0)", (await page.inputValue("#dow")) === "1" && (await page.inputValue("#hh")) === "0" && (await page.inputValue("#mm")) === "0");

  // 3. weekly_usage wins over a stale legacy `used`
  setGist({ weekly_usage: 61, used: 10, dow: 1, hh: 0, mm: 0, ts: Date.now() + 20 });
  await focus();
  check("weekly_usage preferred over legacy used (61 vs 10)", (await txt()) === "本周已用 61%", await txt());

  // 4. Gist without any weekly number is ignored (not read as 0%)
  setGist({ dow: 1, hh: 0, mm: 0, ts: Date.now() + 30, current_session: 99 });
  await focus();
  check("Gist with no weekly number ignored, value stays 61 (not 0, session 99 not shown)", (await txt()) === "本周已用 61%" && !/99/.test(await page.locator("body").innerText()), await txt());

  // 5. fractional value
  setGist({ weekly_usage: 12.5, used: 12.5, dow: 1, hh: 0, mm: 0, ts: Date.now() + 40 });
  await focus();
  check("Fractional weekly_usage 12.5 -> '本周已用 12.5%'", (await txt()) === "本周已用 12.5%", await txt());

  // 6. automatic polling (no focus event): wait for the 20 s interval
  setGist({ weekly_usage: 70, used: 70, dow: 1, hh: 0, mm: 0, ts: Date.now() + 50 });
  const t0 = Date.now(); let ok = false;
  while (Date.now() - t0 < 26000) { if ((await txt()) === "本周已用 70%") { ok = true; break; } await sleep(500); }
  check("Gist update picked up automatically by polling (no click, no focus)", ok, `took ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  // 7. advice / reminder sheet on level rise from a synced update
  await page.evaluate(() => document.getElementById("close").click());
  setGist({ weekly_usage: 100, used: 100, dow: 1, hh: 0, mm: 0, ts: Date.now() + 60 });
  await focus();
  check("Synced update to 100% opens the advice sheet (reminder)", await page.evaluate(() => document.getElementById("modal").classList.contains("on")));
  await page.evaluate(() => document.getElementById("close").click());

  // 8. planner writes: manual +1 -> Gist gets weekly_usage AND used, keeps weekly_reset, nothing session
  setGist({ weekly_usage: 30, used: 30, dow: 1, hh: 0, mm: 0, ts: Date.now() + 70, weekly_reset: "Resets Monday 12:00 AM" });
  await focus();
  calls.length = 0;
  await page.click('button[data-d="1"]'); await sleep(1800);
  const g = getGist();
  check("Manual +1 -> Gist weekly_usage=31 & used=31, weekly_reset kept", g.weekly_usage === 31 && g.used === 31 && g.weekly_reset === "Resets Monday 12:00 AM", JSON.stringify(g));
  check("Same Gist PATCHed (no second Gist created)", calls.includes("PATCH /gists/g123") && !calls.some(c => c.startsWith("POST")), calls.join(" | "));

  // 9. 5-hour session (1.8.0): hidden while the Gist has none; shown on its own line once the extension writes it; the weekly number is untouched;
  //    a planner push carries the session fields along instead of erasing them
  check("No 5-hour line while the Gist has no session", await page.locator("#sess").isHidden());
  const rs = new Date(Date.now() + 2 * 3600e3).toISOString();
  setGist({ weekly_usage: 31, used: 31, dow: 1, hh: 0, mm: 0, ts: Date.now() + 80, session_usage: 42.5, session_reset: rs, session_at: Date.now() + 80 });
  await focus(); await sleep(500);
  const sl = await page.locator("#sess").innerText();
  check("5-hour line shows 已用 42.5% + reset time; weekly still 31%", /5 小时窗口：已用 42\.5%.*重置/.test(sl) && (await txt()) === "本周已用 31%", sl + " / " + await txt());
  await page.click('button[data-d="1"]'); await sleep(1800);
  const g2 = getGist();
  check("Planner push keeps session_usage / session_reset in the Gist", g2.weekly_usage === 32 && g2.session_usage === 42.5 && g2.session_reset === rs, JSON.stringify(g2));
  setGist({ ...getGist(), ts: Date.now() + 90, session_usage: 80, session_reset: new Date(Date.now() - 60e3).toISOString(), session_at: Date.now() + 90 });
  await focus(); await sleep(500);
  check("Past reset time -> line says 已重置 instead of an old %", /已重置/.test(await page.locator("#sess").innerText()) && !/80%/.test(await page.locator("#sess").innerText()));

  // 9b. three-in-one card: three tiles with links; ChatGPT numbers typed in are saved, shown and carried into the Gist without touching the weekly plan
  const links = await page.$$eval("#trioGrid .ai a", as => as.map(x => x.href));
  const names = await page.$$eval("#trioGrid .ai .nm", ns => ns.map(x => x.textContent));
  check("Three-in-one: Claude 公司 / Claude 个人 / ChatGPT, each linking to its site; no Gemini", links.length === 3 && /claude\.ai/.test(links[0]) && /claude\.ai/.test(links[1]) && /chatgpt\.com/.test(links[2]) && /Claude 公司/.test(names[0]) && /Claude 个人/.test(names[1]) && !names.some(n => /Gemini/.test(n)), names.join(" | ") + " " + links.join(" "));
  const wk0 = await txt();
  await page.click('[data-edit="chatgpt"]'); await page.fill("#ai5", "92"); await page.fill("#aiw", "40"); await page.click("#aiSave"); await sleep(1800);
  const tile = await page.locator('#trioGrid .ai[data-k="chatgpt"]').innerText();
  check("ChatGPT tile shows 60% left this week, 5-hour 92% -> 快用完; weekly Claude number unchanged", /60%/.test(tile) && /快用完/.test(tile) && (await txt()) === wk0, tile.replace(/\n/g, " "));
  check("ChatGPT numbers synced into the Gist (ai.chatgpt), Claude weekly fields intact", getGist().ai && getGist().ai.chatgpt && getGist().ai.chatgpt.s5 === 92 && getGist().ai.chatgpt.wk === 40 && typeof getGist().weekly_usage === "number", JSON.stringify(getGist()));

  // 10. planning data still there after all this
  ls = await LS();
  check("localStorage planner data intact (key cup.v2, seen.keep still there, token + gist id kept)", ls.seen.keep === 1 && await page.evaluate(() => localStorage.getItem("cup.tok") === "ghp_fake" && localStorage.getItem("cup.gist") === "g123"));

  await b.close(); srv.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall planner cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
const { URL: URL_ } = require("url");
