"use strict";
// Hash-route tests in real Chromium with the real unpacked extension. claude.ai is ONE app shell at /new: the usage page is only the hash
// #settings/usage (client-side, no page load) -- like the real site. The ordinary /new view contains a decoy "Weekly 99% used" row that must NEVER be read.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const EXT = path.resolve(__dirname, "../../extension");
const route = require(path.join(EXT, "route.js"));
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const body = k => F[k].replace(/^<html><body>/, "").replace(/<\/body>.*$/, "");
const row = (t, p) => `<div class="row"><div><p>${t}</p><p>Resets Monday 12:00 AM</p></div><span>${p}% used</span></div>`;
const DECOY = `<main><h2>New chat</h2>${row("Weekly", 99)}</main>`;      // ordinary view: looks like a weekly row, is NOT the usage page
const shell = () => `<html><head><meta charset="utf-8"></head><body><div id="v"></div><script>
  window.__marker = "same-document";
  const USAGE = ${JSON.stringify(body("weekly65_session30"))}, DECOY = ${JSON.stringify(DECOY)};
  const draw = () => { document.getElementById("v").innerHTML = (/^#\\/?settings\\/usage/.test(location.hash) || /^\\/settings\\/usage/.test(location.pathname)) ? USAGE : DECOY; };
  window.addEventListener("hashchange", draw); window.addEventListener("popstate", draw); draw();
</script></body></html>`;
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };
let writes = 0;

async function launch() {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  await ctx.route("https://claude.ai/**", r => r.fulfill({ contentType: "text/html; charset=utf-8", body: shell() }));
  await ctx.route("https://api.github.com/**", async r => {
    const q = r.request(), m = q.method(), p = new URL(q.url()).pathname, j = (s, b) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
    if (m === "GET" && p === "/gists") return j(200, [gist]); if (m === "GET") return j(200, gist);
    if (m === "PATCH") { writes++; Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_fake", refreshMin: 0 }));
  const st = () => sw.evaluate(() => chrome.storage.local.get(["status", "diag"]));
  // wait until the stored diagnostic satisfies fn (or time out), return it and the elapsed ms
  const until = async (fn, ms = 6000) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await st(); if (s.diag && fn(s.diag, s.status)) return { s, ms: Date.now() - t0, ok: true }; await sleep(150); } return { s: await st(), ms, ok: false }; };
  return { ctx, sw, st, until, id: new URL(sw.url()).host };
}

(async () => {
  // ---- R0: pure route logic
  const T = [["/new", "", false, false], ["/new", "#settings/usage", true, true], ["/new", "#/settings/usage", true, true], ["/new", "#settings/billing", true, false], ["/new", "#settings", true, false],
    ["/settings/usage", "", true, true], ["/settings/billing", "", true, false], ["/chat/1", "#usage", false, false], ["/new", "#", false, false]];
  check("R0 route(): pathname + hash table", T.every(([p, h, s, u]) => { const r = route(p, h); return r.settings === s && r.usage === u; }), T.map(([p, h]) => `${p}${h}=${route(p, h).usage}`).join("  "));

  const E = await launch();
  const page = await E.ctx.newPage();

  // ---- R1: ordinary /new
  await page.goto("https://claude.ai/new");
  let r = await E.until(d => d.route && d.scans >= 1, 5000);
  let d = r.s.diag;
  check("R1 /new: route pathname=/new hash='' -> onUsagePage=false, scanned=false", d.route.pathname === "/new" && d.route.hash === "" && d.onUsagePage === false && d.scanned === false, JSON.stringify({ route: d.route, scanned: d.scanned, note: d.note }));
  check("R1 /new: decoy 'Weekly 99%' is on the page but nothing read / written", (await page.locator("body").innerText()).includes("99%") && !r.s.status && writes === 0, `status=${JSON.stringify(r.s.status)} writes=${writes}`);
  check("R1 /new: diagnostics show the route state in the note", /pathname=\/new/.test(d.note || ""), d.note);
  await sleep(2500);
  check("R1 /new: still nothing after waiting (mutation/interval scans do not read an ordinary page)", !(await E.st()).status && writes === 0);

  // ---- R3: switch /new -> #settings/usage with NO page load
  const scansBefore = (await E.st()).diag.scans;
  await page.evaluate(() => { location.hash = "#settings/usage"; });
  r = await E.until((x, st) => x.scanned === true && x.ok === true && st && st.ok, 6000);   // wait for the Gist write too (status is written after diag)
  d = r.s.diag;
  check("R3 /new -> #settings/usage (hashchange, same document): scan triggered, Weekly 65 read", r.ok && d.used === 65 && d.route.hash === "#settings/usage" && d.onUsagePage === true && d.route.via === "hash", `after ${r.ms} ms, scans ${scansBefore}->${d.scans}, route=${JSON.stringify(d.route)}`);
  check("R3 no page reload happened (document marker kept)", (await page.evaluate(() => window.__marker)) === "same-document" && page.url().endsWith("/new#settings/usage"), page.url());
  check("R3 page reading ok and Gist written: weekly_usage=65 (page read and Gist sync are separate steps)", r.s.status && r.s.status.ok && r.s.status.used === 65 && JSON.parse(gist.files["usage.json"].content).weekly_usage === 65 && writes === 1, `writes=${writes}`);
  check("R3 session 30 not in diagnostics", !/30\s*%|current session/i.test(JSON.stringify(d.candidates) + JSON.stringify(d.pctBlocks)), JSON.stringify(d.pctBlocks));
  check("R3 hashchange scan came from the event, not the 30 s timer (< 5 s)", r.ms < 5000, r.ms + " ms");

  // ---- R4: usage -> ordinary page (hash cleared): scan stops, decoy not read
  const w4 = writes;
  await page.evaluate(() => { history.pushState({}, "", "/new"); window.dispatchEvent(new PopStateEvent("popstate")); });   // pathname back to /new without hash
  r = await E.until(x => x.scanned === false && x.route.hash === "", 4000);
  d = r.s.diag;
  check("R4 usage -> /new: diag switches to 'not usage page' (scanned=false, hash empty)", r.ok && d.onUsagePage === false, `after ${r.ms} ms: ${d.note}`);
  await sleep(4000);
  const sv = (await E.st());
  check("R4 after leaving: decoy 99 never read/written (status still 65, no new Gist write)", sv.status.used === 65 && writes === w4 && sv.diag.scanned === false, `status.used=${sv.status.used}, writes ${w4}->${writes}`);

  // ---- R4b: usage via hash, then history.back() to the plain page
  await page.evaluate(() => { location.hash = "#settings/usage"; }); await E.until(x => x.scanned === true, 6000);
  await page.goBack(); await sleep(300);
  r = await E.until(x => x.scanned === false, 4000);
  check("R4b #settings/usage -> history.back(): diag back to 'not usage page'", r.ok && r.s.diag.route.hash === "" , `hash=${JSON.stringify(r.s.diag.route.hash)} url=${page.url()}`);

  // ---- R6: other spellings still recognised
  for (const h of ["#/settings/usage", "#settings/usage?tab=1"]) {
    await page.evaluate(x => { location.hash = x; }, h);
    r = await E.until(x => x.scanned === true && x.route.hash === h, 6000);
    check(`R6 hash '${h}' recognised and scanned`, r.ok && r.s.diag.ok === true, JSON.stringify(r.s.diag.route));
  }
  await page.evaluate(() => { location.hash = "#settings/billing"; }); r = await E.until(x => x.route.hash === "#settings/billing", 4000);
  check("R6 '#settings/billing' is settings but NOT the usage page -> not scanned", r.ok && r.s.diag.onSettings === true && r.s.diag.onUsagePage === false && r.s.diag.scanned === false, JSON.stringify({ s: r.s.diag.onSettings, u: r.s.diag.onUsagePage, sc: r.s.diag.scanned }));

  // ---- R5: popup route display
  await page.evaluate(() => { location.hash = "#settings/usage"; }); await E.until(x => x.scanned === true, 6000);
  let pp = await E.ctx.newPage(); await pp.goto(`chrome-extension://${E.id}/popup.html`); await sleep(3500);
  await pp.evaluate(() => { document.getElementById("set").open = true; document.getElementById("adv").open = true; });
  let t = await pp.locator("body").innerText();
  check("R5 popup (tab at /new#settings/usage): shows pathname=/new + hash=#settings/usage, usage page = yes (via hash), 【用量页】", /pathname=\/new/.test(t) && /hash=#settings\/usage/.test(t) && /是用量页：✔|是否用量页：✔ 是（经 hash）/.test(t) && /\/new#settings\/usage 【用量页】/.test(t), t.split("\n").filter(l => /路由|用量页/.test(l)).join(" | "));
  check("R5 popup default view: Weekly 65% + 读取成功", /Weekly Usage\s*65%/.test(t) && /读取成功/.test(t), (await pp.locator("#wk").innerText()).replace(/\n/g, " "));
  await pp.close();
  await page.evaluate(() => { history.pushState({}, "", "/new"); window.dispatchEvent(new PopStateEvent("popstate")); }); await E.until(x => x.scanned === false, 4000);
  await E.sw.evaluate(() => chrome.storage.local.remove(["status", "gist"]));
  pp = await E.ctx.newPage(); await pp.goto(`chrome-extension://${E.id}/popup.html`); await sleep(3500);
  await pp.evaluate(() => { document.getElementById("set").open = true; document.getElementById("adv").open = true; });
  t = await pp.locator("body").innerText();
  check("R5 popup (tab at plain /new): 页面未就绪, lists '/new', not a live read (shows the earlier reading as 上次读数)", /页面未就绪：请在 claude.ai 打开 设置 → 用量/.test(t) && /\/new — ✔ 已注入/.test(t) && /否 — 不会扫描/.test(t) && !/读取成功 ·/.test(t) && /显示上次读数/.test(t), (await pp.locator("#wk").innerText()).replace(/\n/g, " "));
  await E.ctx.close();

  // ---- R7: direct load of /new#settings/usage and of /settings/usage
  for (const u of ["https://claude.ai/new#settings/usage", "https://claude.ai/settings/usage"]) {
    const E2 = await launch(); const p2 = await E2.ctx.newPage(); await p2.goto(u);
    const x = await E2.until((dd, st) => dd.scanned === true && dd.ok === true && st && st.ok, 9000);   // status is written after diag
    check(`R7 direct load ${u.replace("https://claude.ai", "")} -> read 65`, x.ok && x.s.diag.used === 65 && x.s.status.ok, JSON.stringify(x.s.diag.route));
    await E2.ctx.close();
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall route cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
