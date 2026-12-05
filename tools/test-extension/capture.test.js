"use strict";
// Real Chromium + the real unpacked extension: "capture from any page" (1.7.0). The claude.ai usage API is faked by replacing fetch() inside the service
// worker (the test controls its answers and counts its calls); claude.ai pages / GitHub are fixtures (no real network, no real token).
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const SRC = path.resolve(__dirname, "../../extension");
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };
const getGist = () => JSON.parse(gist.files["usage.json"].content);
const iso = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return d.toISOString(); })();   // next Monday 00:00 local

async function launch() {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${SRC}`, `--load-extension=${SRC}`] });
  const body = k => F[k].replace(/^<html><body>/, "").replace(/<\/body>.*$/, "");
  await ctx.route("https://claude.ai/**", r => {
    const u = new URL(r.request().url());
    if (/\/completion$/.test(u.pathname)) return r.fulfill({ contentType: "text/event-stream", body: "event: message_stop\ndata: {}\n\n" });
    r.fulfill({ contentType: "text/html; charset=utf-8", body: u.pathname === "/settings/usage" ? `<html><head><meta charset="utf-8"></head><body>${body("weekly65_session30")}</body></html>` : `<html><body><main>chat</main></body></html>` });
  });
  await ctx.route("https://api.github.com/**", r => {
    const q = r.request(), m = q.method(), p = new URL(q.url()).pathname, j = (s, b) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
    if (m === "GET" && p === "/gists") return j(200, [gist]); if (m === "GET") return j(200, gist);
    if (m === "PATCH") { Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_fake", refreshMin: 0 }));
  // fake claude.ai API inside the worker: globalThis.__api = { status, used, delay }, globalThis.__n = number of /usage requests
  await sw.evaluate(iso => {
    globalThis.__api = { status: 200, used: 63.4, delay: 0 }; globalThis.__n = 0;
    const real = self.fetch.bind(self);
    self.fetch = async (u, o) => {
      u = String(u);
      if (!u.startsWith("https://claude.ai/api/")) return real(u, o);
      const a = globalThis.__api; if (a.delay) await new Promise(r => setTimeout(r, a.delay));
      if (/\/usage$/.test(u)) globalThis.__n++;
      if (a.status !== 200) return new Response("{}", { status: a.status });
      const json = /\/usage$/.test(u) ? { five_hour: { utilization: 31, resets_at: iso }, seven_day: { utilization: a.used, resets_at: iso } } : [{ uuid: "org-1", capabilities: ["chat"] }];
      return new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } });
    };
  }, iso);
  const id = new URL(sw.url()).host;
  const api = o => sw.evaluate(o => Object.assign(globalThis.__api, o), o);
  const n = () => sw.evaluate(() => globalThis.__n);
  const store = k => sw.evaluate(k => chrome.storage.local.get(k), k);
  const popup = async (wait = 2500) => { const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/popup.html`); await sleep(wait); return p; };
  return { ctx, sw, id, api, n, store, popup };
}
const gaugeUsed = p => p.locator("#wkused").innerText();
const claudePages = ctx => ctx.pages().filter(p => /claude\.ai/.test(p.url()));

(async () => {
  // ================= A. no claude.ai tab at all: clicking the extension icon (= opening the popup) captures by itself
  let E = await launch();
  let pp = await E.popup(3000);
  check("A1 no claude.ai tab open: the popup captured the weekly number from the API (本周已用 63.4%)", (await gaugeUsed(pp)) === "本周已用 63.4%", await gaugeUsed(pp));
  check("A2 status line says the number is current (已同步 with a clock time incl. seconds)", /已同步 \d\d:\d\d:\d\d/.test(await pp.locator("#status").innerText()), await pp.locator("#status").innerText());
  let s = await E.store(["weekly", "capture", "orgId", "lastResetAt"]);
  check("A3 stored: weekly 63.4 via api, capture ok, organisation id cached, reset moment from the API", s.weekly.used === 63.4 && s.weekly.via === "api" && s.capture.state === "ok" && s.capture.via === "api" && s.orgId === "org-1" && s.lastResetAt && s.lastResetAt.dow === 1 && s.lastResetAt.hh === 0, JSON.stringify(s));
  check("A4 Gist written (weekly_usage 63.4, reset Monday 00:00) + 5-hour session 31 in its own fields; weekly untouched by it", getGist().weekly_usage === 63.4 && getGist().used === 63.4 && getGist().dow === 1 && getGist().session_usage === 31 && typeof getGist().session_at === "number", JSON.stringify(getGist()));
  const BUD = require(path.join(SRC, "budget.js"));
  check("A5 toolbar badge = today's remaining for 63.4% (same maths as the gauge)", (await E.sw.evaluate(() => chrome.action.getBadgeText({}))) === BUD.plan(63.4, { dow: 1, hh: 0, mm: 0 }, Date.now()).text, await E.sw.evaluate(() => chrome.action.getBadgeText({})));
  check("A6 no tab was opened or navigated by any of this", claudePages(E.ctx).length === 0);
  await pp.close();

  // ================= B. the refresh button
  pp = await E.popup(2500);
  const rf = pp.locator("#rf");
  check("B1 refresh button exists, is a circular-arrow icon with NO visible text, and its accessible name is 刷新", (await rf.count()) === 1 && (await rf.innerText()).trim() === "" && (await rf.locator("svg").count()) === 1 && (await rf.getAttribute("aria-label")) === "刷新");
  await rf.hover(); await sleep(250);
  check("B2 hovering it shows an instant '刷新' tooltip (not covering the button)", (await pp.locator("#tip").isVisible()) && (await pp.locator("#tip").innerText()) === "刷新" && await (async () => { const t = await pp.locator("#tip").boundingBox(), b = await rf.boundingBox(); return t.y >= b.y + b.height - 1 || t.y + t.height <= b.y + 1; })());
  await pp.mouse.move(5, 300); await sleep(200);
  check("B3 tooltip hides when the pointer leaves", !(await pp.locator("#tip").isVisible()));
  await E.api({ used: 70, delay: 900 }); const n0 = await E.n();
  await rf.click(); await sleep(250);
  check("B4 clicking it: button spins and is disabled while capturing", (await rf.evaluate(e => e.classList.contains("spin") && e.disabled)) === true);
  await sleep(2200);
  check("B5 new number shown right after (本周已用 70%), one more API request, spinner gone", (await gaugeUsed(pp)) === "本周已用 70%" && (await E.n()) > n0 && (await rf.evaluate(e => !e.classList.contains("spin") && !e.disabled)), `${await gaugeUsed(pp)} n=${await E.n()}`);
  check("B6 Gist follows the new number", getGist().weekly_usage === 70, JSON.stringify(getGist()));
  await api0(E); await pp.close();

  // ================= C. the popup keeps itself fresh while it stays open (20 s timer) — checked through the single-flight / call counter instead of waiting 20 s
  const nA = await E.n();
  const results = await E.sw.evaluate(async () => { const r = await Promise.all([captureNow({ why: "t" }), captureNow({ why: "t" }), captureNow({ why: "t" })]); return r.map(x => x.ok); });
  check("C1 simultaneous triggers share ONE request (single flight)", results.every(Boolean) && (await E.n()) === nA + 1, `calls +${(await E.n()) - nA}`);

  // ================= D. history rounding tolerance (API one decimal vs page whole number must not wipe the week)
  await E.sw.evaluate(() => chrome.storage.local.remove("history"));
  await E.sw.evaluate(async () => { await recordHistory({ used: 40.4 }); await recordHistory({ used: 40 }); await recordHistory({ used: 41 }); });
  let h = (await E.store("history")).history;
  check("D1 40.4 then the page's rounded 40 does not reset the history; 41 is added", h.samples.length === 2 && h.samples[0][1] === 40.4 && h.samples[1][1] === 41, JSON.stringify(h.samples));
  await E.sw.evaluate(async () => { await recordHistory({ used: 5 }); });
  h = (await E.store("history")).history;
  check("D2 a real drop (41 -> 5, the quota was reset) starts the week again", h.samples.length === 1 && h.samples[0][1] === 5, JSON.stringify(h.samples));
  await E.ctx.close();

  // ================= E. API blocked (401): falls back to the usage page
  E = await launch(); await E.api({ status: 401 });
  const up = await E.ctx.newPage(); await up.goto("https://claude.ai/settings/usage"); await sleep(3000);
  pp = await E.popup(5000);
  s = await E.store(["weekly", "capture"]);
  check("E1 API 401 + usage tab open: number comes from the page (65, via page); capture still ok", s.weekly.used === 65 && s.weekly.via === "page" && s.capture.state === "ok" && s.capture.via === "page", JSON.stringify({ w: s.weekly, c: s.capture }));
  check("E2 popup shows 本周已用 65%", (await gaugeUsed(pp)) === "本周已用 65%", await gaugeUsed(pp));
  await up.close(); await pp.close();

  // ================= F. API blocked, NO usage tab: popup open never opens tabs; the refresh BUTTON may open one in the background, read it and close it
  await E.sw.evaluate(() => chrome.storage.local.remove(["weekly", "status", "capture", "history", "diag"]));
  pp = await E.popup(3500);
  const pagesA = claudePages(E.ctx).length;
  check("F1 API 401, no usage tab, popup just opened: no tab was opened", pagesA === 0 && (await E.store("capture")).capture.state === "failed", JSON.stringify((await E.store("capture")).capture));
  check("F2 the reason is shown (没能刷新：没有登录 claude.ai) instead of a silent stale number", /没能刷新：没有登录 claude\.ai/.test(await pp.locator("#status").innerText()), await pp.locator("#status").innerText());
  // Playwright cannot intercept the FIRST request of a tab that an extension opens (it would hit the real site), so the test reloads that tab through the
  // fixture a moment after it appears; this stands in for the real, signed-in claude.ai loading normally.
  E.ctx.on("page", p => { if (/claude\.ai\/settings\/usage/.test(p.url())) setTimeout(() => p.goto("https://claude.ai/settings/usage").catch(() => {}), 400); });
  await pp.locator("#rf").click();
  let sawTab = false; for (let i = 0; i < 40; i++) { if (claudePages(E.ctx).length) sawTab = true; if ((await E.store("weekly")).weekly) break; await sleep(250); }
  await sleep(1200);
  s = await E.store(["weekly", "capture"]);
  check("F3 refresh button as last resort: opened a background usage tab, read 65 from it", sawTab && s.weekly && s.weekly.used === 65 && s.weekly.via === "page" && s.capture.state === "ok", JSON.stringify(s));
  check("F4 and closed that tab again", claudePages(E.ctx).length === 0, claudePages(E.ctx).map(p => p.url()).join());
  check("F5 popup shows the number now (本周已用 65%)", (await gaugeUsed(pp)) === "本周已用 65%", await gaugeUsed(pp));
  await E.ctx.close();

  // ================= G. last good number stays when a later capture fails
  E = await launch(); pp = await E.popup(3000);
  await E.api({ status: 403, used: 63.4 }); await pp.locator("#rf").click(); await sleep(6000);   // manual: API fails -> background usage tab (fixture, 65) is used
  await E.sw.evaluate(() => chrome.storage.local.set({ weekly: { used: 51, resetAt: { dow: 1, hh: 0, mm: 0 }, reset: "Resets Monday 12:00 AM", at: Date.now() - 3600e3, via: "api" } }));
  const bad = await E.sw.evaluate(async () => { const r = await captureNow({ why: "alarm" }); return r; });
  check("G1 alarm-style capture without API and without usage tab fails quietly (ok false, no tab opened)", bad.ok === false && claudePages(E.ctx).length === 0, JSON.stringify(bad));
  check("G2 the last good weekly (51) is still stored", (await E.store("weekly")).weekly.used === 51);
  await E.ctx.close();

  // ================= H. event triggers
  E = await launch();
  const tab = await E.ctx.newPage(); await tab.goto("https://claude.ai/new"); await sleep(3000);
  const nH = await E.n();
  await tab.evaluate(() => fetch("/api/organizations/org-1/chat_conversations/abc/completion", { method: "POST", body: "{}" }).then(r => r.text()));
  await sleep(6500);
  check("H1 a finished Claude reply (…/completion request completed) triggers a capture ~3 s later", (await E.n()) > nH, `${nH} -> ${await E.n()}`);
  const nH2 = await E.n();
  await tab.evaluate(async () => { for (let i = 0; i < 3; i++) await fetch("/api/organizations/org-1/chat_conversations/abc/completion", { method: "POST", body: "{}" }).then(r => r.text()); });
  await sleep(6500);
  check("H2 several replies in a row are debounced into ONE capture", (await E.n()) === nH2 + 1, `${nH2} -> ${await E.n()}`);
  const other = await E.ctx.newPage(); await other.goto("about:blank"); await sleep(300);
  const nH3 = await E.n(); await sleep(15500);
  await tab.bringToFront(); await sleep(2500);
  check("H3 switching to a claude.ai tab triggers a capture (throttled to once per 15 s)", (await E.n()) > nH3, `${nH3} -> ${await E.n()}`);
  const nH4 = await E.n(); await other.bringToFront(); await sleep(300); await tab.bringToFront(); await sleep(1500);
  check("H4 flipping back within 15 s does not hammer the API", (await E.n()) === nH4, `${nH4} -> ${await E.n()}`);
  // timer
  await E.sw.evaluate(() => chrome.storage.local.set({ refreshMin: 1 })); await sleep(800);
  const al = await E.sw.evaluate(() => chrome.alarms.get("cup-auto")); const nT = await E.n();
  await E.sw.evaluate(() => chrome.alarms.create("cup-auto", { when: Date.now() + 800, periodInMinutes: 1 })); await sleep(3500);
  const au = (await E.store("auto")).auto;
  check("H5 the 1-minute timer exists and each tick performs a real capture (no tab reload)", al && al.periodInMinutes === 1 && (await E.n()) > nT && au.lastTick && au.lastTick.action === "capture" && au.lastTick.ok === true && au.lastTick.via === "api", JSON.stringify({ al, au }));
  await E.ctx.close();

  console.log(failed ? `\n${failed} FAILED` : "\nall capture cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
async function api0(E) { await E.api({ status: 200, used: 63.4, delay: 0 }); }
