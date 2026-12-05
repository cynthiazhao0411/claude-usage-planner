"use strict";
// Real Chromium + real unpacked extension + real popup.html (claude.ai / GitHub are fixtures: no real network, no real token).
// Covers: Weekly shown while token missing/revoked, ordinary tabs not overriding a usage reading, last reading kept when the usage tab closes,
// token save/change, popup = planner small window (gauge == badge), no manual controls, default view free of debug info, token never in diagnostics.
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
const openSet = p => p.evaluate(() => { document.getElementById("set").open = true; });   // Weekly / Gist cards live in the collapsed 设置与同步 section
const wk = async p => { await openSet(p); return (await p.locator("#wk").innerText()).replace(/\n/g, " "); };
const sy = async p => { await openSet(p); return (await p.locator("#sy").innerText()).replace(/\n/g, " "); };
const badgeNow = E => E.sw.evaluate(() => chrome.action.getBadgeText({}));
const BUD = require(path.join(SRC, "budget.js"));

(async () => {
  // ---- P1/P2: NO token. usage tab + /chat + /new tabs (the ordinary tabs are opened LAST so their scans are the newest)
  let E = await launch({});
  const u = await E.ctx.newPage(); await u.goto("https://claude.ai/settings/usage"); await sleep(2500);
  const c1 = await E.ctx.newPage(); await c1.goto("https://claude.ai/chat/b8cb307c"); const c2 = await E.ctx.newPage(); await c2.goto("https://claude.ai/new"); await sleep(2500);
  let pp = await E.popup();
  const body = await pp.locator("body").innerText();   // default view: 设置与同步 and Advanced Diagnostics are closed
  let a = await wk(pp), b = await sy(pp);
  check("P1 no token: Weekly still shows the real 65% + 读取成功 (token does not affect Weekly)", /Weekly Usage\s*65%/.test(a) && /读取成功/.test(a) && /Reset Time\s*Monday, 12:00 AM$/.test(a.replace(/ 读取成功.*$/, "").replace(/\s*5-Hour Session.*$/, "")) && !/还没读到数据/.test(await pp.locator("body").innerText()), a);
  const bb = async id => (await pp.locator(id).boundingBox());
  const lab = await pp.locator("#wk .row:nth-child(2) .k").boundingBox(), val = await pp.locator("#rst").boundingBox();
  check("P1b Reset Time label and its value are on the same line; value is only 'Monday, 12:00 AM' (no 'Resets', no Chinese repeat)", Math.abs(lab.y - val.y) < 4 && (await pp.locator("#rst").innerText()) === "Monday, 12:00 AM" && !/Resets|周一/.test(a), `${lab.y} vs ${val.y}`);
  check("P2 no token: Gist Sync says 等待配置 Token", /等待配置 Token/.test(b), b);
  let s = await E.store(["diag", "weekly", "tabScans"]);
  check("P3 ordinary /chat and /new scans did not overwrite the stored usage snapshot (diag.scanned, used 65); tabScans records all 3 tabs", s.diag && s.diag.scanned === true && s.diag.used === 65 && Object.keys(s.tabScans || {}).length === 3 && s.weekly && s.weekly.used === 65, JSON.stringify({ scanned: s.diag && s.diag.scanned, used: s.diag && s.diag.used, tabs: Object.keys(s.tabScans || {}).length, weekly: s.weekly && s.weekly.used }));
  const banned = ["候选数字", "pathname", "hash=", "已注入", "进度条", "progressbar", "Claude Code", "Chats", "Cowork", "Other", "Session", "session", "99%", "扫描"];
  check("P4 default view shows no debug info (candidates, pathname/hash, 已注入, progressbars, other categories, Session, decoy 99%)", banned.every(w => !body.includes(w)), body.replace(/\n+/g, " | "));
  check("P5 设置与同步, 本周详情 and Advanced Diagnostics are all collapsed by default", await (async () => { const p5 = await E.popup(); const r = await p5.evaluate(() => ["set", "wkd", "adv"].every(i => document.getElementById(i).open === false)); await p5.close(); return r; })());   // fresh popup: P1 already opened 设置

  // ---- P6: usage tab closed -> 页面未就绪, last reading kept and labelled, no fake live success
  await u.close(); await sleep(500); await pp.close(); pp = await E.popup();
  a = await wk(pp);
  check("P6 usage tab closed: 页面未就绪 + last reading shown as 上次读数 (not a live 读取成功)", /65%/.test(a) && /页面未就绪/.test(a) && /显示上次读数/.test(a) && !/读取成功 ·/.test(a), a);

  // ---- P7: token save / change
  await pp.fill("#tok", "ghp_FAKE_TOKEN_ONE"); await pp.click("#save"); await sleep(600);
  s = await E.store(["token", "refreshMin"]);
  check("P7 token saved (no timer setting any more), input cleared, placeholder says 已保存", s.token === "ghp_FAKE_TOKEN_ONE" && s.refreshMin === undefined && (await pp.locator("#rm").count()) === 0 && (await pp.inputValue("#tok")) === "" && /已保存/.test(await pp.getAttribute("#tok", "placeholder")));
  await pp.fill("#tok", "ghp_FAKE_TOKEN_TWO"); await pp.click("#save"); await sleep(600);
  check("P8 token can be changed", (await E.store("token")).token === "ghp_FAKE_TOKEN_TWO");
  await pp.evaluate(() => { document.getElementById("set").open = true; document.getElementById("adv").open = true; });
  const diagTxt = await pp.locator("#diag").textContent();
  check("P9 diagnostics contain no token (neither old nor new)", !/FAKE_TOKEN|ghp_/.test(diagTxt) && /"tokenSaved": true/.test(diagTxt));
  await E.ctx.close();

  // ---- P10: revoked token (GitHub 401) -> Weekly correct, Gist 同步失败 shown separately
  E = await launch({ token: "ghp_REVOKED", github: "401" });
  await (await E.ctx.newPage()).goto("https://claude.ai/settings/usage"); await sleep(3500);
  pp = await E.popup(); a = await wk(pp); b = await sy(pp);
  check("P10 revoked token: Weekly 65% 读取成功, Gist 同步失败 + 令牌无效", /65%/.test(a) && /读取成功/.test(a) && /同步失败/.test(b) && /令牌无效/.test(b), a + " || " + b);
  await E.ctx.close();

  // ---- P11: the popup is the planner's small window: gauge number == toolbar badge, same colour rule, week details expandable
  E = await launch({ token: "ghp_FAKE" });
  const up = await E.ctx.newPage(); await up.goto("https://claude.ai/settings/usage"); await sleep(3000);
  pp = await E.popup();
  const want = BUD.plan(65, { dow: 1, hh: 0, mm: 0 }, Date.now()), wantB = BUD.badge(65, { dow: 1, hh: 0, mm: 0 }, Date.now());
  const big = (await pp.locator("#left").innerText()).trim(), gt = (await pp.locator("#gt").innerText()).trim();
  const bt = await badgeNow(E);
  check("P11 gauge shows today's remaining (same number as the toolbar badge) with 今天还能用 / 今天已超", big === (want.left >= 0 ? want.text : want.text.slice(1)) + "%" && bt === wantB.text && gt === (want.left >= 0 ? "今天还能用" : "今天已超"), `gauge=${big} ${gt} badge=${bt} expected=${want.text}`);
  check("P11b weekly used shown small under the number (本周已用 65%), pill + one-line message present", /本周已用 65%/.test(await pp.locator("#wkused").innerText()) && (await pp.locator("#pill").isVisible()) && /到今天累计额度/.test(await pp.locator("#msg").innerText()));
  const col = await pp.locator("#left").evaluate(e => e.style.color);
  check("P11c gauge colour follows the green / yellow / red level", col === ["var(--ok)", "var(--warn)", "var(--bad)"][want.level], `${col} level=${want.level}`);
  check("P11d status line says 已同步 (usage page read + Gist written)", /已同步/.test(await pp.locator("#status").innerText()), await pp.locator("#status").innerText());
  check("P12 no manual controls: no 手动刷新 button, no +/- / custom amount inputs", (await pp.locator("#refresh").count()) === 0 && !/手动/.test(await pp.locator("body").innerText()) && (await pp.locator("[data-d], #cv, #cm, #cp").count()) === 0);
  check("P12b 本周详情 is hidden until opened, then shows the week bar and 7 day columns", !(await pp.locator("#cols").isVisible()) && await (async () => { await pp.click("#wkd summary"); return (await pp.locator("#cols .col").count()) === 7 && (await pp.locator("#wkbar .u").isVisible()); })());
  await pp.click("#advice"); const vis = await pp.locator("#advbox").isVisible();
  check("P12c 转移建议 opens the routing advice with 3 links", vis && (await pp.locator("#routes a").count()) === 3);
  await E.ctx.close();

  // ---- P13: no reading yet -> neutral gauge, no fake number, no crash
  E = await launch({ token: "ghp_FAKE" });
  await (await E.ctx.newPage()).goto("https://claude.ai/new"); pp = await E.popup();
  check("P13 no usage reading: gauge shows —, 转移建议 hidden, message says to open 设置 → 用量", (await pp.locator("#left").innerText()).trim() === "—" && !(await pp.locator("#advice").isVisible()) && /还没有读数/.test(await pp.locator("#msg").innerText()), await pp.locator("#msg").innerText());
  await E.ctx.close();

  // ---- P14: real daily columns from the weekly history + hover text (clock frozen to Wednesday 2026-11-25 12:00Z inside the popup page)
  E = await launch({ token: "ghp_FAKE" });
  pp = await E.ctx.newPage();
  const NOW = Date.parse("2026-11-25T12:00:00Z");
  await pp.addInitScript(T => { const RD = Date; window.Date = class extends RD { constructor(...a) { if (a.length === 0) super(T); else super(...a); } static now() { return T; } }; }, NOW);
  await pp.goto(`chrome-extension://${E.id}/popup.html`);
  const ws = await pp.evaluate(() => self.CUP_budget.plan(0, null, Date.now()).ws), at = (d, h) => ws + d * 864e5 + h * 36e5;
  await E.sw.evaluate(o => chrome.storage.local.set(o), { weekly: { used: 33, reset: "Resets Monday 12:00 AM", resetAt: { dow: 1, hh: 0, mm: 0 }, at: NOW },
    history: { ws, samples: [[at(0, 10), 12], [at(0, 20), 20], [at(1, 9), 31], [at(2, 9), 33]] } });   // Mon 20 (over 6), Tue +11 (debt 6 -> over 3), Wed +2 (today)
  await pp.reload(); await sleep(2500); await pp.click("#wkd summary");
  const tips = await pp.locator("#cols .col").evaluateAll(els => els.map(e => e.dataset.tip));
  check("P14 Monday tip: used 20 of 14 -> 糟糕，超了 6%", tips[0] === "周一 · 当天预算 14%\n当天用了 20%\n糟糕，超了 6%，会占用后面的额度", JSON.stringify(tips[0]));
  check("P14b Tuesday tip: carries Monday's 6% debt, ends 3% over", tips[1] === "周二 · 当天预算 14%\n当天用了 11%\n另外要补前一天超出的 6%\n糟糕，超了 3%，会占用后面的额度", JSON.stringify(tips[1]));
  check("P14c Wednesday (today) tip: 目前 wording, 太好了 still 9% left; Thursday 还没到", tips[2] === "周三 · 当天预算 14%\n今天目前用了 2%\n另外要补前一天超出的 3%\n太好了，目前还余了 9%" && tips[3] === "周四：还没到", JSON.stringify(tips.slice(2, 4)));
  const fills = i => pp.locator(`#cols .col:nth-child(${i}) .b i`).evaluateAll(els => els.map(e => ({ h: Math.round(parseFloat(e.style.height)), bg: e.style.backgroundColor || e.style.background })));
  const f1 = await fills(1), f2 = await fills(2), f3 = await fills(3), f4 = await fills(4);
  check("P14d Monday: one full red fill; Tuesday: red debt part (43%) + red rest (57%, full column); Wednesday: red 21% debt + green own use; Thursday empty",
    f1.length === 1 && f1[0].h === 100 && /bad/.test(f1[0].bg) && f2.length === 2 && f2[0].h === 43 && /bad/.test(f2[0].bg) && f2[1].h === 57 && /bad/.test(f2[1].bg) && f3.length === 2 && f3[0].h === 21 && /bad/.test(f3[0].bg) && /ok/.test(f3[1].bg) && f4.length === 0, JSON.stringify([f1, f2, f3, f4]));
  await pp.hover("#cols .col:nth-child(1)"); await sleep(200);
  check("P14e hovering Monday shows the tooltip with that text", (await pp.locator("#tip").isVisible()) && (await pp.locator("#tip").innerText()).includes("糟糕，超了 6%"), await pp.locator("#tip").innerText());
  await pp.mouse.move(5, 5); await sleep(200);
  check("P14f tooltip hides again when the pointer leaves", !(await pp.locator("#tip").isVisible()));
  await E.sw.evaluate(() => chrome.storage.local.remove("history")); await sleep(600);
  const tips2 = await pp.locator("#cols .col").evaluateAll(els => els.map(e => e.dataset.tip));
  check("P14g without any history: earlier days say 没有记录, today counts from the live reading (从开始记录算起), nothing crashes", /没有记录/.test(tips2[0]) && /没有记录/.test(tips2[1]) && /从开始记录算起/.test(tips2[2]), JSON.stringify(tips2.slice(0, 3)));
  await E.ctx.close();

  console.log(failed ? `\n${failed} FAILED` : "\nall popup cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
