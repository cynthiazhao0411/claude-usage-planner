"use strict";
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const F = require("./fixtures");
const NEW = fs.readFileSync(path.join(__dirname, "../../extension/parse.js"), "utf8");
const OLD = process.env.OLD_PARSE ? fs.readFileSync(process.env.OLD_PARSE, "utf8") : null;

const cases = [
  ["Weekly 65 + Session 30 (+ weekly paragraph mentioning 30%)", "weekly65_session30", r => r.ok && r.used === 65 && /Monday 12:00 AM/.test(r.reset)],
  ["Same, weekly row first", "weekly65_session30_reversed", r => r.ok && r.used === 65],
  ["65 and % used in separate text nodes", "split_text_nodes", r => r.ok && r.used === 65],
  ["Only aria-valuenow, no visible text", "aria_only", r => r.ok && r.used === 65],
  ["Weekly 65 + Storage 80% elsewhere", "storage80", r => r.ok && r.used === 65],
  ["Storage 80% only (no weekly) -> not read as weekly", "storage_only", r => !r.ok],
  ["No weekly row at all (session + paragraph)", "no_weekly", r => !r.ok],
  ["Unlabelled '66% used' row -> not weekly", "unlabelled_weekly", r => !r.ok],
  ["Two different weekly rows -> refuse", "conflicting_weekly", r => !r.ok && /65/.test(r.reason) && /41/.test(r.reason)],
  ["'Weekly limits' heading + All models 65, Sonnet 30, Session 50", "heading_allmodels", r => r.ok && r.used === 65 && /Monday/.test(r.reset)],
  ["'All models' under Current session heading -> not weekly", "allmodels_under_session", r => !r.ok],
  ["'All models' with no heading -> not weekly", "allmodels_no_heading", r => !r.ok],
  ["'35% remaining' on weekly row -> 65 used", "remaining", r => r.ok && r.used === 65],
  ["Chinese UI: 本周 65 + 当前会话 30", "zh", r => r.ok && r.used === 65 && /周一/.test(r.reset)],
  ["Chinese UI: 每周限额 / 所有模型", "zh_heading", r => r.ok && r.used === 65],
  ["Screenshot 2 values: weekly 66, session 54", "weekly66_session54", r => r.ok && r.used === 66],
  // ---- task 2: label tolerance
  ...[["typo_weeek","weeek"],["typo_weak","weak"],["typo_wekly","wekly"],["typo_weeky","Weeky"],["week_plain","Week"],["weekly_plain","Weekly"],["weekly_limits","Weekly limits"],
      ["your_week","Your week"],["wk","wk"],["seven_day","7-day limit"],["zh_zhou","周"],["zh_benzhou","本周"],["zh_meizhou","每周"],["zh_meiyizhou","每一周"],
      ["zh_meizhou_tc","每週"],["zh_zhou_limit","周限额"],["zh_yizhou","一周"],["ja","毎週"]]
    .map(([k, l]) => [`Label "${l}" (+ session 30 ignored) -> 65`, k, r => r.ok && r.used === 65 && /Monday|周一/.test(r.reset)]),
  ["Typo heading 'Weeekly limits' + All models", "typo_heading_allmodels", r => r.ok && r.used === 65],
  ["Chinese heading 每一周 + 所有模型, reset 将于周五 09:00 重置", "zh_heading_meizhou", r => r.ok && r.used === 65 && r.resetAt && r.resetAt.dow === 5 && r.resetAt.hh === 9],
  ["Weekend / Monthly / 周一 / Seek are NOT weekly labels", "not_week", r => !r.ok],
  ["Reset 'Fri 9:00 AM' -> dow 5, 09:00", "reset_fri", r => r.ok && r.resetAt && r.resetAt.dow === 5 && r.resetAt.hh === 9 && r.resetAt.mm === 0],
  ["Reset 'Monday 12:00 AM' -> dow 1, 00:00", "weekly65_session30", r => r.ok && r.resetAt && r.resetAt.dow === 1 && r.resetAt.hh === 0 && r.resetAt.mm === 0],
  ["Reset '周五 下午3:30 重置' -> dow 5, 15:30", "reset_zh_pm", r => r.ok && r.resetAt && r.resetAt.dow === 5 && r.resetAt.hh === 15 && r.resetAt.mm === 30],
  ["Relative reset 'in 2 days 4 hr' -> text kept, resetAt null", "reset_relative", r => r.ok && r.resetAt === null && /in 2 days/.test(r.reset)],
  ["Session only -> not ok", "session_only", r => !r.ok],
  ["Diagnostics never contain session rows (any fixture with a session row)", "weekly65_session30", r => !JSON.stringify(r).match(/session/i) && r.candidates.length === 1],
  ["Diagnostics never contain session rows (session only page)", "session_only", r => !JSON.stringify(r).match(/session|2:30|54/i) && r.candidates.length === 0],
];

(async () => {
  const b = await chromium.launch(), pg = await b.newPage();
  const run = async (src, key) => { await pg.setContent(F[key]); await pg.addScriptTag({ content: src }); return pg.evaluate(() => JSON.parse(JSON.stringify(window.CUP_parse(document)))); };
  let fail = 0;
  for (const [name, key, check] of cases) {
    const r = await run(NEW, key), pass = !!check(r); if (!pass) fail++;
    const old = OLD ? await run(OLD, key) : null;
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}\n      new: ${r.ok ? `ok used=${r.used} reset="${r.reset}"` : "no-write: " + r.reason}` +
      (old ? `\n      old: ${old.ok ? `ok used=${old.used}` : "no-write: " + old.reason}` : ""));
  }
  await b.close();
  console.log(fail ? `\n${fail} FAILED` : `\nall ${cases.length} parse cases passed`);
  process.exit(fail ? 1 : 0);
})();
