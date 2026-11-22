"use strict";
// Whole chain in one browser: real extension (loaded unpacked) reads a claude.ai usage-page fixture -> fake GitHub Gist -> real planner page picks it up.
const { chromium } = require("playwright");
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const F = require("./fixtures");
const ROOT = path.resolve(__dirname, "../.."), EXT = path.join(ROOT, "extension");
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, q.url.split("?")[0] === "/" ? "index.html" : q.url.split("?")[0]);
  if (q.url.startsWith("/sw.js")) { r.writeHead(404); return r.end(); }   // no planner service worker in this test: it would bypass the fake GitHub routes
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" }[path.extname(f)] || "text/plain" }); r.end(fs.readFileSync(f));
});
// the existing Gist, in the OLD format, with the planner's own reset setting
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: Date.now() - 60000 }) } } };
const getGist = () => JSON.parse(gist.files["usage.json"].content);
const calls = []; let failed = 0, pageKey = "weekly65_session30";
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => srv.listen(0, r));
  const URL = "http://localhost:" + srv.address().port + "/index.html";
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  await ctx.route("https://claude.ai/**", r => r.fulfill({ contentType: "text/html; charset=utf-8", body: F[pageKey] }));
  await ctx.route("https://api.github.com/**", async r => {
    const q = r.request(), m = q.method(), p = new URL_(q.url()).pathname; calls.push(m + " " + p);
    const j = (s, x) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(x) });
    if (m === "GET" && p === "/gists") return j(200, [gist]);
    if (m === "GET") return j(200, gist);
    if (m === "PATCH") { Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_fake", refreshMin: 0 }));

  const planner = await ctx.newPage();
  await planner.addInitScript(() => { if (!localStorage.getItem("cup.v2")) { localStorage.setItem("cup.v2", JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 })); localStorage.setItem("cup.tok", "ghp_fake"); localStorage.setItem("cup.gist", "g123"); } });
  await planner.goto(URL); await sleep(1200);
  const txt = () => planner.locator("#wkused").textContent();
  check("Planner starts from the existing Gist/data: 40%", (await txt()) === "本周已用 40%", await txt());

  const usage = await ctx.newPage();
  await usage.goto("https://claude.ai/settings/usage"); await sleep(4500);
  let g = getGist();
  check("Extension -> Gist: weekly_usage=65, reset Mon 00:00 (page: weekly 65, session 30)", g.weekly_usage === 65 && g.used === 65 && g.dow === 1 && g.hh === 0 && g.mm === 0 && !/session/i.test(JSON.stringify(g)), JSON.stringify(g));
  await planner.evaluate(() => window.dispatchEvent(new Event("focus"))); await sleep(700);
  check("Planner shows 65% and reset Monday 00:00 after the extension wrote the Gist", (await txt()) === "本周已用 65%" && (await planner.inputValue("#dow")) === "1" && (await planner.inputValue("#hh")) === "0", await txt());

  // page value changes (typo'd label this time), no click anywhere: extension notices via MutationObserver / rescan -> planner polls
  pageKey = "typo_weeek"; await usage.reload(); await sleep(4500);
  pageKey = "reset_fri";
  await usage.reload(); await sleep(4500);
  g = getGist();
  check("Reset changed on the page (Fri 9:00) -> Gist dow/hh/mm = 5/9/0", g.dow === 5 && g.hh === 9 && g.mm === 0 && g.weekly_usage === 65, JSON.stringify(g));
  pageKey = "weekly66_session54"; await usage.reload(); await sleep(4500);
  g = getGist();
  check("Weekly 65 -> 66 on the page -> Gist weekly_usage=66", g.weekly_usage === 66 && g.used === 66, JSON.stringify(g));
  const t0 = Date.now(); let ok = false;
  while (Date.now() - t0 < 26000) { if ((await txt()) === "本周已用 66%") { ok = true; break; } await sleep(500); }
  check("Planner picked up 66% by itself (auto poll, no click)", ok, `took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  check("Reset back to Monday 00:00 in planner", (await planner.inputValue("#dow")) === "1" && (await planner.inputValue("#hh")) === "0");

  // session-only page: nothing changes anywhere
  const before = JSON.stringify(gist.files), planBefore = await txt(); calls.length = 0;
  pageKey = "session_only"; await usage.reload(); await sleep(4500);
  const st = await sw.evaluate(() => chrome.storage.local.get("status"));
  check("Page with only Current Session: Gist unchanged, planner unchanged, no GitHub writes", JSON.stringify(gist.files) === before && (await txt()) === planBefore && !calls.some(c => !c.startsWith("GET")) && !/session|54|2:30/i.test(JSON.stringify(st.status)), JSON.stringify(st.status));

  await ctx.close(); srv.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall chain cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
const { URL: URL_ } = require("url");
