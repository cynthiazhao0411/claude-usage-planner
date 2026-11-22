"use strict";
// Loads the real unpacked extension in Chromium. claude.ai and api.github.com are intercepted (no real network): the usage page is a fixture.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const EXT = path.resolve(__dirname, "../../extension");
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };
const log = [];
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-"));
  const ctx = await chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  let page_key = "weekly65_session30";
  await ctx.route("https://claude.ai/**", r => r.fulfill({ contentType: "text/html; charset=utf-8", body: F[page_key] }));
  await ctx.route("https://api.github.com/**", async r => {
    const q = r.request(), m = q.method(), p = new URL(q.url()).pathname;
    log.push(m + " " + p);
    const j = (s, b) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
    if (m === "GET" && p === "/gists") return j(200, [gist]);
    if (m === "GET") return j(200, gist);
    if (m === "PATCH") { Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_fake", refreshMin: 0 }));
  const page = await ctx.newPage();
  await page.goto("https://claude.ai/settings/usage");
  await page.waitForTimeout(4500);   // content.js scans ~1.2s after load
  const st = await sw.evaluate(() => chrome.storage.local.get(["status", "lastSent", "gistId"]));
  const g = JSON.parse(gist.files["usage.json"].content);
  const ok1 = st.status.ok && st.status.used === 65 && g.weekly_usage === 65 && g.used === 65 && g.dow === 1 && g.hh === 0 && st.status.reset === "Resets Monday 12:00 AM";
  console.log(`${ok1 ? "PASS" : "FAIL"}  extension loaded in Chromium, usage page (weekly 65 / session 30) -> Gist weekly_usage=${g.weekly_usage} dow/hh/mm=${g.dow}/${g.hh}/${g.mm}, status="${st.status.msg}", reset="${st.status.reset}"\n      requests: ${log.join(" | ")}`);
  await ctx.close();
  process.exit(ok1 ? 0 : 1);
})().catch(e => { console.error("E2E ERROR", e.message); process.exit(2); });
