"use strict";
// Real Chromium + real unpacked extension + real popup.html. claude.ai / GitHub are fixtures (no real network).
const { chromium } = require("playwright");
const path = require("path"), os = require("os"), fs = require("fs");
const F = require("./fixtures");
const SRC = path.resolve(__dirname, "../../extension");
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const usageBody = k => F[k].replace(/^<html><body>/, "").replace(/<\/body>.*$/, "");
const gist = { id: "g123", description: "claude-usage-planner-sync", files: { "usage.json": { content: JSON.stringify({ used: 40, dow: 3, hh: 5, mm: 30, ts: 1 }) } } };
const gistWrites = [];

async function launch(extDir) {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "pw-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] });
  let key = "weekly65_session30";
  const home = k => `<html><body><a id="go" href="/settings/usage">Settings</a><div id="app"></div><script>document.getElementById("go").addEventListener("click",e=>{e.preventDefault();history.pushState({},"","/settings/usage");setTimeout(()=>{document.getElementById("app").innerHTML=${JSON.stringify(usageBody(k))}},300)})</script></body></html>`;
  await ctx.route("https://claude.ai/**", r => { const p = new URL(r.request().url()).pathname; r.fulfill({ contentType: "text/html; charset=utf-8", body: p === "/" ? home(key) : F[key] }); });
  await ctx.route("https://api.github.com/**", async r => {
    const q = r.request(), m = q.method(), p = new URL(q.url()).pathname, j = (s, b) => r.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(b) });
    if (m === "GET" && p === "/gists") return j(200, [gist]); if (m === "GET") return j(200, gist);
    if (m === "PATCH") { gistWrites.push(1); Object.assign(gist.files["usage.json"], JSON.parse(q.postData()).files["usage.json"]); return j(200, gist); }
    return j(404, {});
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
  await sw.evaluate(() => chrome.storage.local.set({ token: "ghp_SECRET_TOKEN_123", refreshMin: 0 }));
  const id = new URL(sw.url()).host;
  const popup = async () => { const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/popup.html`); await sleep(3500); return p; };
  return { ctx, sw, id, popup, setKey: k => { key = k; } };
}
const headline = async p => { await p.evaluate(() => { document.getElementById("set").open = true; }); return (await p.locator("#wk").innerText()) + " | " + (await p.locator("#sy").innerText()); };   // Weekly + Gist cards (inside 设置与同步); Advanced Diagnostics stays closed
const txt = async p => { await p.evaluate(() => { document.getElementById("set").open = true; document.getElementById("adv").open = true; }); return await p.locator("body").innerText(); };   // default view + Advanced Diagnostics

(async () => {
  // ---------- A. current extension: SPA navigation, popup shows all three layers
  let E = await launch(SRC);
  let usage = await E.ctx.newPage(); await usage.goto("https://claude.ai/"); await usage.click("#go"); await sleep(4500);
  let pp = await E.popup(); let t = await txt(pp);
  const h = await headline(pp);
  check("A1 SPA navigation Home -> Settings/Usage: default view shows Weekly 65% + 读取成功, Gist 已同步", /65%/.test(h) && /读取成功/.test(h) && /已同步/.test(h) && !(await pp.locator("#adv").evaluate(e => e.open && false)), h.replace(/\n/g, " "));
  check("A1b Advanced Diagnostics is collapsed by default", await (async () => { const p2 = await E.ctx.newPage(); await p2.goto(`chrome-extension://${E.id}/popup.html`); const o = await p2.locator("#adv").evaluate(e => e.open); await p2.close(); return o === false; })());
  check("A2 popup: script injected ✔, /settings matched ✔, Weekly label found, candidate 65 listed", /已注入/.test(t) && /是否用量页：✔ 是/.test(t) && /找到 Weekly 标签：✔/.test(t) && /65% ←/.test(t));
  check("A3 popup: message layer ✔ and Gist layer reported separately (已写入 Gist)", /后台收到过页面消息/.test(t) && /(已写入 Gist|Gist 已是最新.*上次写入)/.test(t) && /③ Gist 同步/.test(t), t.split("\n").filter(l => /消息传递|后台|Gist 同步|Gist/.test(l)).join(" | "));
  const diagTxt = await pp.locator("#diag").textContent();
  check("A4 diagnostics contain no token and no session text", !/SECRET_TOKEN|ghp_/.test(diagTxt) && !/current session|2:30|30% used/i.test(diagTxt), diagTxt.slice(0, 160).replace(/\n/g, " "));
  await E.ctx.close();

  // ---------- B. reading works but Gist fails (bad token) -> "page read OK" and "Gist failed" are distinguishable
  E = await launch(SRC);
  await E.ctx.route("https://api.github.com/**", r => r.fulfill({ status: 401, contentType: "application/json", body: "{}" }));   // later route wins
  usage = await E.ctx.newPage(); await usage.goto("https://claude.ai/settings/usage"); await sleep(4500);
  pp = await E.popup(); t = await txt(pp);
  const hb = await headline(pp);
  check("B  Weekly 65% stays correct while Gist shows 同步失败 (令牌无效) as a separate item", /65%/.test(hb) && /读取成功/.test(hb) && /同步失败/.test(hb) && /令牌无效/.test(hb) && /每周读数：65%/.test(t) && /Gist 写入失败：令牌无效/.test(t), hb.replace(/\n/g, " "));
  await E.ctx.close();

  // ---------- C. OLD-style manifest (content script only on /settings/*): the script is NOT injected after an SPA navigation.
  // 1.7.0: opening the popup captures, and a capture that finds an open usage tab without the script injects it itself (self-heal); the manual
  // 重新注入 button stays for the case where that cannot happen.
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "extold-")); for (const f of fs.readdirSync(SRC)) fs.copyFileSync(path.join(SRC, f), path.join(old, f));
  const mf = JSON.parse(fs.readFileSync(path.join(old, "manifest.json"), "utf8")); mf.content_scripts[0].matches = ["https://claude.ai/settings/*"]; fs.writeFileSync(path.join(old, "manifest.json"), JSON.stringify(mf));
  E = await launch(old);
  usage = await E.ctx.newPage(); await usage.goto("https://claude.ai/"); await usage.click("#go"); await sleep(4000);
  const pre = await E.sw.evaluate(() => chrome.storage.local.get("diag"));
  check("C0 (precondition) old manifest: nothing was injected by navigation alone, the worker never got a page message", !pre.diag);
  pp = await E.popup(); await sleep(6000); t = await txt(pp);
  check("C1 opening the popup self-heals: script injected into the open usage tab, Weekly 65 read, Gist written, no manual button needed", /65%/.test(await headline(pp)) && /读取成功/.test(await headline(pp)) && /已写入 Gist|Gist 已是最新/.test(t) && !(await pp.locator("#reinj").isVisible()), (await headline(pp)).replace(/\n/g, " "));
  await E.ctx.close();

  // ---------- D. unrecognised DOM: popup explains what it saw, session masked, nothing written
  gistWrites.length = 0; E = await launch(SRC); E.setKey("unknown_dom");
  usage = await E.ctx.newPage(); await usage.goto("https://claude.ai/settings/usage"); await sleep(4500);
  pp = await E.popup(); t = await txt(pp); const dd = await pp.locator("#diag").textContent();
  const hd = await headline(pp);
  check("D1 unrecognised weekly: 读取失败 (not 'not ready'), no fake number; Advanced sees '41% used'; Session text masked", /读取失败/.test(hd) && !/\d+%\s/.test(await pp.locator("#wkv").innerText() + " ") && /41% used/.test(t) && /session row, hidden/.test(t) && !/Current session/i.test(dd), hd.replace(/\n/g, " "));
  check("D2 nothing written to Gist; sync shows 等待读取 (not 同步失败)", gistWrites.length === 0 && /等待读取/.test(hd) && !/同步失败/.test(hd));
  await E.ctx.close();

  // ---------- E. 'Weekly: 65% used' in one text block, and Chinese 每一周 65%
  for (const [k, want] of [["inline_weekly", 65], ["inline_weeek_zh", 65]]) {
    E = await launch(SRC); E.setKey(k);
    usage = await E.ctx.newPage(); await usage.goto("https://claude.ai/settings/usage"); await sleep(4500);
    const st = await E.sw.evaluate(() => chrome.storage.local.get("status"));
    check(`E  one-block label+number (${k}) -> ${want}, session 30 ignored`, st.status && st.status.ok && st.status.used === want, JSON.stringify(st.status && { ok: st.status.ok, used: st.status.used, msg: st.status.msg }));
    await E.ctx.close();
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall diag cases passed"); process.exit(failed ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(2); });
