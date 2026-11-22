// Page fixtures re-created from the user's screenshots (English UI). The real claude.ai DOM was NOT available offline,
// so class names / nesting are plausible stand-ins; what matters is label text, row grouping and number placement.
const row = (title, pct, reset, aria) => `
  <div class="row"><div class="left"><p>${title}</p><p class="sub">${reset}</p></div>
  <div class="bar" ${aria ? `role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"` : ""}><i style="width:${pct}%"></i></div>
  <span class="pct">${pct}% used</span></div>`;
const intro = `<p>Your weekly limit resets Monday night, before Monday's work starts. Usage may reach 30% faster during peak hours.</p>`;
const page = (inner) => `<html><body><div class="settings"><nav><a>Account</a><a>Usage</a><a>Privacy</a></nav><main><h2>Plan usage limits</h2>${inner}</main></body></html>`;

module.exports = {
  // 1. the reported failure: weekly 65 + session 30, weekly paragraph that also mentions 30%
  weekly65_session30: page(`${intro}${row("Current session", 30, "Resets at 2:30 PM")}${row("This week", 65, "Resets Monday 12:00 AM")}`),
  // same, weekly first
  weekly65_session30_reversed: page(`${row("This week", 65, "Resets Monday 12:00 AM")}${row("Current session", 30, "Resets at 2:30 PM")}`),
  // number split over two text nodes ("65" + "% used"), as React renders {n}% used
  split_text_nodes: page(`${row("Current session", 30, "Resets at 2:30 PM")}
     <div class="row"><div><p>This week</p><p>Resets Monday 12:00 AM</p></div><span class="pct"><b>65</b>% used</span></div>`),
  // aria progressbar, number only in aria
  aria_only: page(`<div class="row"><div><p>Current session</p></div><div role="progressbar" aria-valuenow="30" aria-valuemax="100"></div></div>
     <div class="row"><div><p>This week</p><p>Resets Monday 12:00 AM</p></div><div role="progressbar" aria-valuenow="65" aria-valuemax="100"></div></div>`),
  // 2. Storage 80% elsewhere on the page (with and without its own label)
  storage80: page(`${row("Current session", 30, "Resets at 2:30 PM")}${row("This week", 65, "Resets Monday 12:00 AM")}
     <h2>Storage</h2>${row("Storage", 80, "")}<div class="row"><span class="pct">80% used</span></div>`),
  // storage only, weekly absent: must not be read as weekly
  storage_only: page(`${row("Current session", 30, "Resets at 2:30 PM")}<h2>Storage</h2>${row("Storage", 80, "")}`),
  // 3. weekly not recognisable
  no_weekly: page(`${intro}${row("Current session", 54, "Resets at 2:30 PM")}`),
  unlabelled_weekly: page(`${row("Current session", 54, "Resets at 2:30 PM")}<div class="row"><span class="pct">66% used</span></div>`),
  conflicting_weekly: page(`${row("This week", 65, "Resets Monday 12:00 AM")}${row("Weekly", 41, "Resets Monday 12:00 AM")}`),
  // "Weekly limits" heading + "All models" layout (newer Claude layout), per-model rows must be ignored
  heading_allmodels: page(`${row("Current session", 50, "Resets at 2:30 PM")}
     <section><h3>Weekly limits</h3>${row("All models", 65, "Resets Monday 12:00 AM")}${row("Sonnet only", 30, "Resets Monday 12:00 AM")}</section>`),
  // "All models" under a session heading must NOT count
  allmodels_under_session: page(`<section><h3>Current session</h3>${row("All models", 30, "Resets at 2:30 PM")}</section>`),
  // "All models" with no heading at all
  allmodels_no_heading: page(`${row("All models", 30, "")}`),
  // remaining instead of used
  remaining: page(`${row("This week", 35, "Resets Monday 12:00 AM").replace("35% used", "35% remaining")}`),
  // Chinese UI
  zh: page(`${row("当前会话", 30, "重置时间：14:30")}${row("本周", 65, "重置时间：周一 00:00")}`),
  zh_heading: page(`${row("当前会话", 30, "重置时间：14:30")}<section><h3>每周限额</h3>${row("所有模型", 65, "重置时间：周一 00:00")}</section>`),
  // 12:13 screenshot: 66% weekly, session 54%
  weekly66_session54: page(`${row("Current session", 54, "Resets at 2:30 PM")}${row("This week", 66, "Resets Monday 12:00 AM")}`),

  // ---- label tolerance (task 2): every variant sits next to a session row that must be ignored
  ...Object.fromEntries([
    ["typo_weeek", "weeek"], ["typo_weak", "weak"], ["typo_wekly", "wekly"], ["typo_weeky", "Weeky"], ["week_plain", "Week"], ["weekly_plain", "Weekly"],
    ["weekly_limits", "Weekly limits"], ["your_week", "Your week"], ["wk", "wk"], ["seven_day", "7-day limit"],
    ["zh_zhou", "周"], ["zh_benzhou", "本周"], ["zh_meizhou", "每周"], ["zh_meiyizhou", "每一周"], ["zh_meizhou_tc", "每週"], ["zh_zhou_limit", "周限额"], ["zh_yizhou", "一周"], ["ja", "毎週"],
  ].map(([k, label]) => [k, page(`${row("Current session", 30, "Resets at 2:30 PM")}${row(label, 65, "Resets Monday 12:00 AM")}`)])),
  // typo'd heading + All models
  typo_heading_allmodels: page(`${row("Current session", 50, "Resets at 2:30 PM")}<section><h3>Weeekly limits</h3>${row("All models", 65, "Resets Monday 12:00 AM")}${row("Sonnet only", 30, "")}</section>`),
  zh_heading_meizhou: page(`<section><h3>每一周</h3>${row("所有模型", 65, "将于周五 09:00 重置")}</section>`),
  // words that must NOT be taken for "week"
  not_week: page(`${row("Weekend", 65, "")}${row("Monthly", 40, "")}${row("周一", 20, "")}${row("Seek", 10, "")}`),
  // reset formats
  reset_fri: page(`${row("This week", 65, "Resets Fri 9:00 AM")}`),
  reset_relative: page(`${row("This week", 65, "Resets in 2 days 4 hr")}`),
  reset_zh_pm: page(`${row("本周", 65, "周五 下午3:30 重置")}`),
  // only a session on the page: nothing weekly -> nothing written, and the session text must not appear in diagnostics
  session_only: page(`${row("Current session", 54, "Resets at 2:30 PM")}`),
  // label and number in ONE text block
  inline_weekly: page(`<div class="a">Current session: 30% used</div><div class="b">Weekly: 65% used</div><div class="r">Resets Monday 12:00 AM</div>`),
  inline_weeek_zh: page(`<div>当前会话 30%</div><div>每一周 65%</div>`),
  // a page whose % texts cannot be tied to any label (diagnostics must show them, session text must be masked)
  unknown_dom: page(`<div><span>Plan limits</span><span>41% used</span></div><div><span>Current session</span><span>30% used</span></div>`),
};
