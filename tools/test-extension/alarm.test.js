"use strict";
// 2.0.0: no background schedule. The extension holds no alarms permission, creates no alarm, and a browser start reads nothing.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const SRC = path.resolve(__dirname, "../../extension");
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const man = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
  check("N1 manifest has no 'alarms' permission", !man.permissions.includes("alarms"), JSON.stringify(man.permissions));
  const bg = fs.readFileSync(path.join(SRC, "background.js"), "utf8");
  check("N2 background.js never creates an alarm or a timer loop", !/alarms\.create|onAlarm|setInterval/.test(bg));
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${SRC}`, `--load-extension=${SRC}`] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sleep(1500);
  check("N3 chrome.alarms is not available to the extension", await sw.evaluate(() => typeof chrome.alarms === "undefined"));
  const before = await sw.evaluate(() => chrome.storage.local.get("capture"));
  await sw.evaluate(() => chrome.storage.local.remove("capture"));
  await sw.evaluate(() => chrome.runtime.onStartup.dispatch && chrome.runtime.onStartup.dispatch());   // simulate browser start
  await sleep(1500);
  const after = await sw.evaluate(() => chrome.storage.local.get("capture"));
  check("N4 browser start does not read claude.ai (no capture recorded)", !after.capture, JSON.stringify(after));
  check("N5 no claude.ai tab was opened", ctx.pages().every(p => !/claude\.ai/.test(p.url())));
  const st = await sw.evaluate(() => chrome.storage.local.get(["refreshMin", "auto"]));
  check("N6 old timer settings are gone", st.refreshMin === undefined && st.auto === undefined, JSON.stringify(st) + " before=" + JSON.stringify(before));
  await ctx.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall no-timer cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
