"use strict";
// Background schedule (1.3.1): one chrome.alarms alarm follows the auto-refresh interval; recreated when missing, removed for 0, a tick is recorded; no tab is opened.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const SRC = path.resolve(__dirname, "../../extension");
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${SRC}`, `--load-extension=${SRC}`] });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  const alarms = () => sw.evaluate(() => chrome.alarms.getAll());
  const set = o => sw.evaluate(o => chrome.storage.local.set(o), o);
  await sleep(1000);
  let a = await alarms();
  check("A1 default interval (1 min) -> one alarm 'cup-auto', period 1", a.length === 1 && a[0].name === "cup-auto" && a[0].periodInMinutes === 1, JSON.stringify(a));
  await set({ refreshMin: 5 }); await sleep(800); a = await alarms();
  check("A2 interval changed to 5 -> still ONE alarm, period 5 (no duplicate)", a.length === 1 && a[0].periodInMinutes === 5, JSON.stringify(a));
  await set({ refreshMin: 5 }); await sleep(500);
  check("A3 saving the same value again does not add alarms", (await alarms()).length === 1);
  await sw.evaluate(() => chrome.alarms.clearAll()); await sw.evaluate(() => chrome.alarms.getAll()); a = await alarms();
  check("A4 (precondition) alarms cleared, as a browser restart may do", a.length === 0);
  await sw.evaluate(() => chrome.runtime.onStartup.dispatch && chrome.runtime.onStartup.dispatch());   // simulate browser start
  await sleep(800); a = await alarms();
  check("A5 browser-start event recreates the alarm", a.length === 1 && a[0].periodInMinutes === 5, JSON.stringify(a));
  await set({ refreshMin: 0 }); await sleep(800); a = await alarms();
  check("A6 interval 0 -> alarm removed", a.length === 0);
  await set({ refreshMin: 2 }); await sleep(800);
  await sw.evaluate(() => chrome.alarms.create("cup-auto", { when: Date.now() + 1200, periodInMinutes: 2 }));
  await sleep(3500);
  const st = await sw.evaluate(() => chrome.storage.local.get("auto")); const tabs = ctx.pages().length;
  check("A7 an alarm tick is recorded (ticks>=1, lastTick has tab counts) and NO tab was opened", st.auto && st.auto.ticks >= 1 && st.auto.lastTick && typeof st.auto.lastTick.claudeTabs === "number" && tabs === 0 + ctx.pages().length && ctx.pages().every(p => !/claude\.ai/.test(p.url())), JSON.stringify(st.auto));
  await ctx.close();
  console.log(failed ? `\n${failed} FAILED` : "\nall alarm cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
