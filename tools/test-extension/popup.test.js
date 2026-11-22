"use strict";
// Real Chromium + real unpacked extension + real popup.html (claude.ai / GitHub are fixtures: no real network, no real token).
// Covers: Weekly shown while token missing/revoked, ordinary tabs not overriding a usage reading, last reading kept when the usage tab closes,
// token save/change, manual refresh (button click and reload fallback), default view free of debug info, token never in diagnostics.
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const SRC = path.resolve(__dirname, "../../extension");
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const usageBody = F.weekly65_session30.replace(/^<html><body>/, "").replace(/<\/body>.*$/, "");
const REFRESH_BTN = `<button aria-label="Refresh" onclick="window.__clicks=(window.__clicks||0)+1">↻</button>`;
const chatPage = `<html><body><main><h2>Chat</h2><p>Weekly 99% used</p></main></body></html>`;   // decoy: ordinary page, must never be read
const usagePage = withBtn => `<html><head><meta charset="utf-8"></head><body><script>window.__marker="loaded"</script>${withBtn ? REFRESH_BTN : ""}${usageBody}</body></html>`;
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };

async function launch({ token, github = "ok", withBtn = true } = {}) {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${SRC}`, `--load-extension=${SRC}`] });
  await ctx.route("https://claude.ai/**", r => { const p = new URL(r.request().url()).pathname; r.fulfill({ contentType: "text/html; charset=utf-8", body: p === "/settings/usage" ? usagePage(withBtn) : chatPage }); });
  await ctx.route("https://api.github.com/**", r => {
    const q = r.request(), m = q.method(), p = new URL(q.url()).pathname, j = (s, b) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
    if (github === "401") return j(401, {});
    if (m === "GET" && p === "/gists") return j(200, [gist]); if (m === "GET") return j(200, gist);
    if (m === "PATCH") { Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(t => chrome.storage.local.set(Object.assign({ refreshMin: 0 }, t ? { token: t } : {})), token || "");
  const id = new URL(sw.url()).host;
  const store = k => sw.evaluate(k => chrome.storage.local.get(k), k);
  const popup = async () => { const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/popup.html`); await sleep(3500); return p; };
  return { ctx, sw, id, store, popup };
}
const wk = async p => (await p.locator("#wk").innerText()).replace(/\n/g, " ");
const sy = async p => (await p.locator("#sy").innerText()).replace(/\n/g, " ");

(async () => {
  // ---- P1/P2: NO token. usage tab + /chat + /new tabs (the ordinary tabs are opened LAST so their scans are the newest)
  let E = await launch({});
  const u = await E.ctx.newPage(); await u.goto("https://claude.ai/settings/usage"); await sleep(2500);
  const c1 = await E.ctx.newPage(); await c1.goto("https://claude.ai/chat/b8cb307c"); const c2 = await E.ctx.newPage(); await c2.goto("https://claude.ai/new"); await sleep(2500);
  let pp = await E.popup();
  let a = await wk(pp), b = await sy(pp);
  check("P1 no token: Weekly still shows the real 65% + 读取成功 (token does not affect Weekly)", /Weekly Usage\s*65%/.test(a) && /读取成功/.test(a) && /Reset Time\s*Monday, 12:00 AM$/.test(a.replace(/ 读取成功.*$/, "")) && !/还没读到数据/.test(await pp.locator("body").innerText()), a);
  const bb = async id => (await pp.locator(id).boundingBox());
  const lab = await pp.locator("#wk .row:nth-child(2) .k").boundingBox(), val = await pp.locator("#rst").boundingBox();
  check("P1b Reset Time label and its value are on the same line; value is only 'Monday, 12:00 AM' (no 'Resets', no Chinese repeat)", Math.abs(lab.y - val.y) < 4 && (await pp.locator("#rst").innerText()) === "Monday, 12:00 AM" && !/Resets|周一/.test(a), `${lab.y} vs ${val.y}`);
  check("P2 no token: Gist Sync says 等待配置 Token", /等待配置 Token/.test(b), b);
  let s = await E.store(["diag", "weekly", "tabScans"]);
  check("P3 ordinary /chat and /new scans did not overwrite the stored usage snapshot (diag.scanned, used 65); tabScans records all 3 tabs", s.diag && s.diag.scanned === true && s.diag.used === 65 && Object.keys(s.tabScans || {}).length === 3 && s.weekly && s.weekly.used === 65, JSON.stringify({ scanned: s.diag && s.diag.scanned, used: s.diag && s.diag.used, tabs: Object.keys(s.tabScans || {}).length, weekly: s.weekly && s.weekly.used }));
  const body = await pp.locator("body").innerText();   // Advanced Diagnostics is closed, so its content is not part of the visible text
  const banned = ["候选数字", "pathname", "hash=", "已注入", "进度条", "progressbar", "Claude Code", "Chats", "Cowork", "Other", "Session", "session", "99%", "扫描"];
  check("P4 default view shows no debug info (candidates, pathname/hash, 已注入, progressbars, other categories, Session, decoy 99%)", banned.every(w => !body.includes(w)), body.replace(/\n+/g, " | "));
  check("P5 Advanced Diagnostics is collapsed by default", await pp.locator("#adv").evaluate(e => e.open === false));

  // ---- P6: usage tab closed -> 页面未就绪, last reading kept and labelled, no fake live success
  await u.close(); await sleep(500); await pp.close(); pp = await E.popup();
  a = await wk(pp);
  check("P6 usage tab closed: 页面未就绪 + last reading shown as 上次读数 (not a live 读取成功)", /65%/.test(a) && /页面未就绪/.test(a) && /显示上次读数/.test(a) && !/读取成功 ·/.test(a), a);

  // ---- P7: token save / change
  await pp.fill("#tok", "ghp_FAKE_TOKEN_ONE"); await pp.fill("#rm", "7"); await pp.click("#save"); await sleep(600);
  s = await E.store(["token", "refreshMin"]);
  check("P7 token saved and refresh interval saved (7), input cleared, placeholder says 已保存", s.token === "ghp_FAKE_TOKEN_ONE" && s.refreshMin === 7 && (await pp.inputValue("#tok")) === "" && /已保存/.test(await pp.getAttribute("#tok", "placeholder")));
  await pp.fill("#tok", "ghp_FAKE_TOKEN_TWO"); await pp.click("#save"); await sleep(600);
  check("P8 token can be changed", (await E.store("token")).token === "ghp_FAKE_TOKEN_TWO");
  await pp.evaluate(() => { document.getElementById("adv").open = true; });
  const diagTxt = await pp.locator("#diag").textContent();
  check("P9 diagnostics contain no token (neither old nor new)", !/FAKE_TOKEN|ghp_/.test(diagTxt) && /"tokenSaved": true/.test(diagTxt));
  await E.ctx.close();

  // ---- P10: revoked token (GitHub 401) -> Weekly correct, Gist 同步失败 shown separately
  E = await launch({ token: "ghp_REVOKED", github: "401" });
  await (await E.ctx.newPage()).goto("https://claude.ai/settings/usage"); await sleep(3500);
  pp = await E.popup(); a = await wk(pp); b = await sy(pp);
  check("P10 revoked token: Weekly 65% 读取成功, Gist 同步失败 + 令牌无效", /65%/.test(a) && /读取成功/.test(a) && /同步失败/.test(b) && /令牌无效/.test(b), a + " || " + b);
  await E.ctx.close();

  // ---- P11: manual refresh clicks the page's own refresh button (same action as the timer)
  E = await launch({ token: "ghp_FAKE", withBtn: true });
  const up = await E.ctx.newPage(); await up.goto("https://claude.ai/settings/usage"); await sleep(2500);
  pp = await E.popup(); await pp.click("#refresh"); await sleep(1000);
  check("P11 manual refresh -> page's refresh button clicked once, tab not reloaded", (await up.evaluate(() => window.__clicks)) === 1 && (await up.evaluate(() => window.__marker)) === "loaded");
  await sleep(4500);
  check("P11b after refresh the popup re-reads (Weekly 65%, button re-enabled)", /65%/.test(await wk(pp)) && await pp.locator("#refresh").isEnabled());
  await E.ctx.close();

  // ---- P12: no refresh button on the page -> manual refresh reloads the tab (same fallback as the timer)
  E = await launch({ token: "ghp_FAKE", withBtn: false });
  const up2 = await E.ctx.newPage(); await up2.goto("https://claude.ai/settings/usage"); await sleep(2500);
  await up2.evaluate(() => { window.__marker = "survived"; });
  pp = await E.popup(); await pp.click("#refresh"); await sleep(2500);
  check("P12 manual refresh without a page button -> tab reloaded", (await up2.evaluate(() => window.__marker)) === "loaded");
  await sleep(3000); check("P12b after the reload the Weekly value is read again", /65%/.test(await wk(pp)));
  await E.ctx.close();

  // ---- P13: manual refresh with no usage page open -> explanatory message, nothing breaks
  E = await launch({ token: "ghp_FAKE" });
  await (await E.ctx.newPage()).goto("https://claude.ai/new"); pp = await E.popup(); await pp.click("#refresh"); await sleep(400);
  check("P13 manual refresh with no usage tab -> says to open 设置 → 用量", /没有可刷新的用量页/.test(await pp.locator("#saved").innerText()));
  await E.ctx.close();

  console.log(failed ? `\n${failed} FAILED` : "\nall popup cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
