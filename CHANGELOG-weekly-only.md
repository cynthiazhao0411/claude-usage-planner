# Weekly-only 改动 (extension 1.2.0 / planner cup-v26)

- extension/parse.js  Weekly 标签容错（week/weeek/weak/wekly/每周/每一周/每週/周/毎週…）；解析重置时间 -> {dow,hh,mm}；诊断信息不再包含 Session 行；用量页判断不再依赖 Session。
- extension/gist.js   写入 weekly_usage（+ 旧字段 used 镜像）、weekly_reset、dow/hh/mm；保留 Gist 里其他字段；丢弃任何含 session 的字段。沿用同一 Gist（按 description 查找）。
- extension/background.js / content.js / popup.js / manifest.json  适配上述改动，版本 1.2.0。
- app.js (无 UI 改动)  读取 weekly_usage（回退到旧 used）；写入同时带 weekly_usage 与 used；Gist 里没有每周数字时忽略而不是当成 0；手动改重置时间后清掉过期的 weekly_reset 文案。
- sw.js  缓存版本 cup-v25 -> cup-v26，让已安装的 Planner 自动更新。
- tools/test-extension  新增 planner.test.js、chain.test.js，扩充 parse/sync/e2e 测试。

# extension 1.3.0 (popup tidy-up + status logic fix)

- extension/view.js (new)  Pure state logic: Weekly reading state (ok / reading / not-ready / failed) and Gist sync state (已同步 / 同步失败 / 等待配置 Token / 等待读取) are decided separately. A missing or revoked token no longer turns a good Weekly reading into "还没读到数据".
- extension/popup.html / popup.js  Default view = Weekly Usage, Reset Time, GitHub Gist Sync, Token, auto-refresh interval, save, manual refresh. Former diagnostics moved, unchanged, into a collapsed "Advanced Diagnostics" (token never included).
- extension/background.js  Stores the last good Weekly reading (`weekly`) and last read failure (`readFail`) independently of the Gist result; keeps per-tab scan records (`tabScans`); an ordinary-page scan no longer overwrites the usage-page snapshot of another tab; Gist state gets a `detail` field. Gist write logic and data format unchanged.
- extension/content.js  Adds a "refresh" message for the manual button; `refresh()` itself (button click, else reload) and the timer are unchanged.
- extension/parse.js, route.js, gist.js, manifest content_scripts: unchanged. Planner (index.html/app.js/sw.js/...): unchanged.
- tools/test-extension  New view.test.js, popup.test.js; diag.test.js / route.test.js updated to the new popup text (and R3 waits for the Gist write).

# extension 1.3.1 (Reset Time format + background schedule skeleton)

- popup: Reset Time shows only day + time on one line (e.g. "Monday, 12:00 AM"); Advanced Diagnostics unchanged.
- manifest: + "alarms" permission. background.js: one alarm "cup-auto" follows the auto-refresh interval (0 = none); recreated on install / browser start / worker start / setting change; each tick only RECORDS `auto` (ticks, lastTickAt, tab counts) -- no tab is opened or refreshed yet. `auto` is shown in Advanced Diagnostics.
- tools/test-extension/alarm.test.js (new); popup.test.js updated.

# planner cup-v27 + extension popup label
- popup: Token label shortened to "GitHub Token (gist)" (display text only; token save/read/sync/validation untouched).
- app.js: sync status now reads "已同步 hh:mm · 数据时间 hh:mm:ss" -- the second time is the Gist's `ts` (when the weekly number last changed), for comparing with the extension. Read/merge logic unchanged. sw.js cache cup-v26 -> cup-v27.
- tools/test-extension/planner.test.js: + check for the status text.

# planner cup-v28: whole-% daily budget (rounded DOWN)
- app.js calc(): each day's budget = floor(100 * weight / total) -> 14% with equal weights. The rounded-off 2% is not given to any day (day 7 cumulative = 98). New fields: B (per-day budgets), before, dayUsed = max(0, used - before). `left` = cum - used (unchanged meaning).
- Display: budget numbers are integers only (head, pill tooltip, columns, ticks, pace); "left" rounds DOWN, "over" rounds UP, so rounding never inflates what is left.
- Unchanged: Weekly Usage value/display, weekly reset logic, WEIGHTS mechanism, advice sheet, Gist sync. sw.js cache cup-v27 -> cup-v28.
- tools/test-extension/budget.test.js (new): fixed clock/timezone cases for the above.

# planner cup-v29: day-7 bonus (14/14/14/14/14/14/16)
- app.js calc(): days 1-6 = floor(100 * weight / total) = 14% each; the rounded-off remainder (`bonus`, 2%) is added to day 7 only -> 16%, total exactly 100. Cumulative budget of days 1-6 tops out at 84%, so the bonus cannot be spent early. Carry-over, weekly reset, Weekly Usage and Gist sync unchanged.
- Day 7: head reads "今天 16%（基础 14% + 奖励 2%）" and a new #bonus line shows "恭喜你坚持到最后一天！奖励 2% 额度。" (index.html/style.css; hidden on days 1-6). sw.js cache cup-v28 -> cup-v29.
- budget.test.js updated for 14x6+16, sum 100, cum <= 84 on days 1-6, bonus message, bonus not spendable on day 6.

# planner cup-v30: bonus line in small windows + traffic light judged against today's budget
- #bonus moved into the gauge card (no longer `.full`), so "恭喜你坚持到最后一天！奖励 2% 额度。" shows in the mini popup and medium window too (still day 7 only, one element).
- dayLevel(): green/amber/red now compares TODAY'S used part (dayUsed) with today's budget: amber at >= 80% of today's budget, red when it is used up (red boundary identical to before). Before, amber was "used >= 80% of the cumulative total", which on day 7 meant 20% left (more than a whole day) still read "快到今日线了". Days 2-6 amber now starts at 80% of that day's 14%, day 1 unchanged.
- sw.js cache cup-v29 -> cup-v30; budget.test.js 42 checks.

# extension 1.4.0: toolbar badge = daily remaining
- extension/budget.js (new)  Pure function badge(used, resetAt, now): today's remaining budget (whole %, rounded DOWN; over budget shows "-N", rounded UP) and the traffic-light level (green < 80% of today's budget used, amber >= 80%, red = used up). Same maths as app.js calc()/dayLevel().
- extension/background.js  Badge on a good reading now uses budget.js instead of the weekly %: green #0f8a6d / amber #d98a00 / red #c42746 (the planner's colours). "?" (not read) and "!" (token / write error) badges unchanged. Gist writes, parsing, popup, planner: unchanged. manifest version 1.4.0 (was 1.3.1).
- tools/test-extension/badge.test.js (new)  hand-checked cases + 182-combination parity check against the real planner; sync.test.js stub: importScripts accepts several files, badge assertion updated.

# extension 1.4.0 (colour rule update)
- Badge colour by share of TODAY's budget used: <=50% green, 51-70% yellow, >=71% red (over budget = red). Badge only; planner page colours unchanged.

# extension 1.5.0: popup = the planner's small window
- extension/popup.html / popup.css / popup.js  Default view is now the planner's small dark window: gauge (今天还能用 x% / 今天已超), 本周已用, status pill, bonus line (day 7), one-line message, 转移建议 (inline panel with the 3 routes). Under it one status line (synced / not ready / failed ...). 本周详情 (collapsed): week bar + 7 day columns. 设置与同步 (collapsed): Weekly / Reset Time / Gist Sync cards, token, auto-refresh interval, save, Advanced Diagnostics (unchanged content).
- Removed: the 手动刷新 button (and the content.js "refresh" message it used). The timer-based refresh in content.js and the alarm are unchanged. There never were manual +/- inputs in the extension; none were added.
- extension/budget.js  New plan(used, resetAt, now) (same maths as app.js calc(), plus runOut projection); badge() now built on it, so popup gauge == toolbar badge. Colour rule for badge and popup: <=50% of today's budget used green, 51-70% yellow, >=71% red; pill texts follow it ("已超计划" only when really over). Reset moment: from the page, else the last absolute one seen (storage lastResetAt), else Monday 00:00.
- Planner web app (index.html / app.js / style.css / sw.js): unchanged (phone keeps using it).
- tools/test-extension: popup/diag/route tests updated for the new layout (Weekly/Gist cards live in the collapsed 设置与同步); popup.test.js P11-P13 now cover gauge == badge, colour, no manual controls, week details, advice panel, no-reading state.

# extension 1.6.0: weekly history + real daily columns
- extension/background.js  recordHistory(): chrome.storage.local `history` = { ws, samples: [[time, weekly%], ...] }, one sample per CHANGE of the weekly number, current week only (a different week start or a lower number starts it again). Independent of token / Gist. resetFor() shared with the badge.
- extension/budget.js  days(history, plan): per-day real usage = used at end of day - used at start of day; per day { state: future / none / data, u, partial, debtIn, bal, level }. bal = used at end of day - cumulative budget (same as -left in the gauge), so over / left-over agree with the gauge.
- extension/popup.js / popup.css / popup.html  本周详情 columns now show REAL daily usage (not the cumulative waterfall); the part a day ran over appears as a striped red segment at the bottom of the next day; no-record days = dashed empty column, future days = grey dashed. Instant tooltip on hover/focus: "糟糕，超了 x%" / "太好了，余了 x%" (today: 目前...), plus the day's budget, use and the debt it had to pay.
- Planner web app unchanged (its own weekly bars still use its single weekly number).
- tools/test-extension: new days.test.js; sync.test.js (history recorded once per change, other-week history dropped); popup.test.js P14 (tips, fills, hover, no-history).


# extension 1.7.0 (capture from any page + refresh button)
- NEW extension/usage-api.js  weekly number straight from claude.ai's usage endpoint with the browser's own sign-in (undocumented endpoint; only `seven_day` is used, the session number is dropped). Falls back to the page reading (parse.js) when it fails.
- extension/background.js  captureNow(): API (worker) -> API (inside an open claude.ai tab) -> usage page; single-flight; triggers: popup open, 1-min alarm, reply finished (webRequest `*completion*`, debounced 3 s), switching to a claude.ai tab (15 s throttle), install/startup. Automatic captures never open tabs; only the refresh button may open (and close) a background usage tab. History no longer wipes on <= 1.5 point rounding drops.
- extension/popup.*  Circular-arrow refresh button (top right, tooltip "刷新", spins while busy); popup captures on open and every 20 s while open; status line shows the reason when a capture fails.
- extension/content.js  Removed the 3-minute reload timer; refresh only on request.
- extension/view.js  A fresh background capture counts as a live reading.
- manifest  1.7.0, permission `webRequest`; default refresh interval 3 -> 1 min (migrated once).
- tools/test-extension  New usage-api.test.js (21 cases), capture.test.js (29 cases); view.test.js +6; alarm / diag / route tests updated to the new behaviour. popup.test.js P14c/d and chain.test.js ("only Current Session") fail the same way on the original v35 (P14 is timezone dependent: passes with TZ=UTC).

# extension 2.0.0 + planner cup-v31: 5-hour session + no background timer
- usage-api.js: five_hour -> reading.session { used, resetIso } (toSession); seven_day handling unchanged.
- background.js: stores `session`; Gist write signature includes the session; alarms, refreshMin and the browser-start capture removed (reads only on user actions).
- gist.js: writes session_usage / session_reset / session_at; other stray *session* keys still dropped.
- popup: "5 小时窗口" line under the gauge + "5-Hour Session" row; timer setting removed. manifest 2.0.0, no "alarms" permission.
- app.js / index.html / style.css: planner shows the same line from the Gist and carries the session fields along on its own pushes. sw.js cup-v30 -> cup-v31.
- tests: all suites pass (TZ=UTC); alarm.test.js now checks that no timer exists.
