"use strict";
// Reproduces the reported symptom with the extension dir given as argv[2]: open claude.ai HOME, then go to Settings -> Usage the way the
// real app does (client-side navigation, history.pushState, NO page load). Reports whether the content script ever ran.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const EXT = path.resolve(process.argv[2]);
const usageBody = F.weekly65_session30.replace(/^<html><body>/, "").replace(/<\/body>.*$/, "");
const home = `<html><body><a id="go" href="/settings/usage">Settings</a><div id="app"></div><script>
  document.getElementById("go").addEventListener("click", e => { e.preventDefault(); history.pushState({}, "", "/settings/usage");
    setTimeout(() => { document.getElementById("app").innerHTML = ${JSON.stringify(usageBody)}; }, 300); });
</script></body></html>`;
(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  await ctx.route("https://claude.ai/**", r => r.fulfill({ contentType: "text/html; charset=utf-8", body: new URL(r.request().url()).pathname === "/" ? home : F.weekly65_session30 }));
  await ctx.route("https://api.github.com/**", r => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_fake", refreshMin: 0 }));
  const p = await ctx.newPage();
  await p.goto("https://claude.ai/"); await p.click("#go"); await p.waitForTimeout(5000);
  const st = await sw.evaluate(() => chrome.storage.local.get(["status", "diag"]));
  console.log(`url now: ${p.url()}\nextension status after SPA navigation: ${st.status ? JSON.stringify({ ok: st.status.ok, used: st.status.used }) : "NONE  -> popup would say '还没读到数据'"}`);
  await ctx.close();
})();
