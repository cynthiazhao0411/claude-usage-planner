"use strict";
// Claude Usage Planner: spreads the weekly quota across days.
// UI text is Chinese only (see I18N); code and comments are English.
// Data stays in this browser's localStorage. The only network use is the optional sync through your own GitHub Gist.

const DAY = 864e5;
const WEIGHTS = [1, 1, 1, 1, 1, 1, 1]; // relative weight per day since reset; raise a day to budget more for it (each day's budget is then rounded DOWN to a whole %)
const KEY = "cup.v2";
const S = {
  used: 33,                                 // weekly % used
  dow: 1, hh: 0, mm: 0,                     // weekly reset: Monday 00:00 by default
  snap: null, last: null, seen: {},         // start-of-day snapshot, last reading, advice already shown
  lang: "zh", compact: false,
  ts: 0,                                    // time of the last change to used / reset settings (for sync)
};
try { Object.assign(S, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch (e) { /* storage unavailable */ }
S.lang = "zh"; // UI is Chinese only; ignore any stale value saved by an older version
const IS_MINI = new URLSearchParams(location.search).has("mini"); // the small popup (dark theme)
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* ignore */ } };

const app = document.getElementById("app");
const $ = id => app.querySelector("#" + id);  // scoped to #app so it still works inside a pop-out window
const fmt = x => { x = Math.round(x * 10) / 10; return Number.isInteger(x) ? String(x) : x.toFixed(1); };
// Whole-% display that never flatters the budget: what is LEFT rounds down, what is OVER rounds up.
const r6 = x => Math.round(x * 1e6) / 1e6;
const wholeDown = x => Math.floor(r6(x)), wholeUp = x => Math.ceil(r6(x));
const COLORS = ["var(--ok)", "var(--warn)", "var(--bad)"];

const I18N = {
  zh: {
    title: "Claude 用量规划器", usedWeek: "本周已用 (%)", update: "更新", leftToday: "今天还能用", overToday: "今天已超",
    pills: ["宽松，放心用", "快到今日线了", "已超计划"], advBtn: "转移建议",
    weekT: "这一周",
    settings: "设置", resetOn: "每周重置", dayStart: "今天开始时已用 (%)",
    dayStartNote: "每天自动记录。第一次是估算值，不准可以改。",
    apply: "应用", close: "知道了",
    note: "额度每周重置，用不完不会累积，所以留一点余量就好，不必过度省。",
    head: (d, b, bonus) => d === 7 && bonus > 0 ? `本周第 7 天，今天 ${b}%（基础 ${b - bonus}% + 奖励 ${bonus}%）。` : `本周第 ${d} 天，每天固定 ${b}%。`,
    bonusMsg: n => `恭喜你坚持到最后一天！奖励 ${n}% 额度。`,
    msg: (cum, u, over) => `到今天累计额度 ${cum}%，已用 ${fmt(u)}%，` +
      (over > 0 ? `已超出 ${wholeUp(over)}%，超出的部分会占用之后几天的额度。` : `还剩 ${wholeDown(-over)}%。`),
    proj: d => d ? ` 按现在的速度，大约 ${d} 用完。` : " 按现在的速度，可以撑到重置。",
    advTitle: ["很宽松", "快用完了", "已达上限"],
    advDay: l => l >= 0 ? `到今天累计额度还剩 ${wholeDown(l)}%。` : `已经超出计划 ${wholeUp(-l)}%，超出的部分会占用之后几天的额度。`,
    advTail: "主号留给需要长期记忆的任务，其余这样分流：",
    routes: [["策划 / 头脑风暴", "ChatGPT", "适合开放式讨论。"],
             ["文档整理 / 长文总结", "Gemini", "处理大段资料很合适。"],
             ["其他轻量问题", "备用 Claude 账号", "免费号，轻量问题够用。"]],
    web: "打开网页", open: "打开 App",
    popupBlocked: "浏览器拦截了小窗，请允许这个网站弹出窗口。",
  },
};
const t = () => I18N[S.lang];
const LINKS = [["https://chatgpt.com", "chatgpt://"], ["https://gemini.google.com", "googlegemini://"], ["https://claude.ai", "claude://"]];

// Start of the current weekly window: the most recent reset moment that is not in the future.
function weekStart(now) {
  const d = new Date(now);
  d.setHours(S.hh, S.mm, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - S.dow + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

// Budget maths: days 1-6 get a whole-% budget rounded DOWN (100 / 7 = 14.28... -> 14% with equal weights, no decimals).
// What the rounding drops (2% with equal weights) is a fixed bonus that belongs to day 7 ONLY -> 14/14/14/14/14/14/16 = 100.
// The bonus is never part of the cumulative budget of days 1-6 (that tops out at 84%), so it cannot be spent early.
// Allowance up to the end of today is cumulative: unspent budget carries forward, overspending eats into later days.
//   dayUsed = part of today's slice already used (used - budget of the days before today, never below 0)
//   left    = cum - used = what is left of today's budget (negative = over)
function calc() {
  const now = Date.now(), ws = weekStart(now), W = WEIGHTS, tot = W.reduce((x, y) => x + y, 0);
  const B = W.map(w => Math.floor(100 * w / tot));   // base budget per day, whole % only
  const bonus = 100 - B.reduce((x, y) => x + y, 0);  // the rounded-off remainder
  B[6] += bonus;                                     // ...goes to day 7 and nowhere else
  const idx = Math.min(6, Math.max(0, Math.floor((now - ws) / DAY)));
  const frac = Math.min(1, Math.max(0, ((now - ws) - idx * DAY) / DAY));
  const before = B.slice(0, idx).reduce((x, y) => x + y, 0);
  const cum = before + B[idx];
  return { ws, idx, W, B, bonus, tot, daily: B[idx], before, cum, left: cum - S.used, dayUsed: Math.max(0, S.used - before),
           pace: before + B[idx] * frac, now };
}
// Traffic-light level, judged against TODAY'S budget (not the cumulative total, whose 20% grows past a whole day late in the week):
// red = today's budget is used up (used >= cum), amber = 80% or more of today's budget used, green otherwise.
const dayLevel = c => { const b = c.B[c.idx]; return !(b > 0) || r6(c.dayUsed - b) >= 0 ? 2 : r6(c.dayUsed - 0.8 * b) >= 0 ? 1 : 0; };

function render() {
  const T = t(), c = calc(), lv = dayLevel(c), left = c.left;
  document.documentElement.lang = S.lang;
  app.querySelectorAll("[data-i]").forEach(el => { el.textContent = T[el.dataset.i]; });

  $("head").textContent = T.head(c.idx + 1, c.daily, c.bonus);
  const bn = $("bonus"); bn.hidden = !(c.idx === 6 && c.bonus > 0); bn.textContent = bn.hidden ? "" : T.bonusMsg(c.bonus);  // day 7 only
  $("used").value = S.used;
  const arc = $("arc");
  arc.setAttribute("stroke-dasharray", `${(c.cum > 0 ? Math.min(1, S.used / c.cum) : 1) * 100} 100`);
  arc.setAttribute("stroke", COLORS[lv]);
  app.querySelector(".gc .t").textContent = left >= 0 ? T.leftToday : T.overToday;  // "今天还能用 x%" or "今天已超 x%"
  $("left").textContent = `${left >= 0 ? wholeDown(left) : wholeUp(-left)}%`;
  $("left").style.color = COLORS[lv];
  $("wkused").textContent = `本周已用 ${fmt(S.used)}%`;
  $("pill").textContent = T.pills[lv];
  $("pill").style.background = COLORS[lv];
  $("pill").title = `每天计划 ${c.daily}%，到今天累计 ${c.cum}%`;  // hover tooltip
  drawSession();
  drawTrio();

  // Projection: when would the quota run out if the average rate so far continued?
  const elapsed = c.now - c.ws;
  let runOut = "";
  if (S.used > 0 && elapsed > 0.02 * 7 * DAY && elapsed * 100 / S.used < 7 * DAY) {
    runOut = new Date(c.ws + elapsed * 100 / S.used)
      .toLocaleString(S.lang === "zh" ? "zh-CN" : "en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  }
  $("msg").textContent = T.msg(c.cum, S.used, S.used - c.cum) + T.proj(runOut);

  // Week card: progress bar with day dividers, then one column per day (the bar height is that day's budget).
  const ahead = S.used - c.pace, wk = $("wk"); wk.innerHTML = "";
  wk.append(bar(S.used, COLORS[ahead > 5 ? 2 : ahead > 0 ? 1 : 0]));
  let cum = 0; for (let i = 0; i < 6; i++) { cum += c.B[i]; wk.append(mark("tick", cum)); }
  wk.append(mark("now", Math.min(100, c.pace)));
  $("wkl").textContent = `${fmt(S.used)}% / ${wholeDown(c.pace)}%`;
  let acc = 0;  // every column is that day's fixed share; it fills as usage runs through the week, red where it runs past today
  $("cols").innerHTML = c.B.map((b, i) => {
    const start = acc; acc += b;
    const day = new Date(c.ws + i * DAY).toLocaleDateString(S.lang === "zh" ? "zh-CN" : "en-US", { weekday: "short" });
    const f = b > 0 ? Math.min(1, Math.max(0, (S.used - start) / b)) : 0;
    const fill = f > 0 ? `<i style="height:${100 * f}%;background:${i > c.idx ? COLORS[2] : COLORS[lv]}"></i>` : "";
    return `<div class="col ${i < c.idx ? "past" : i === c.idx ? "today" : ""}"><span>${b}</span>` +
           `<div class="b" style="height:100px">${fill}</div><span>${day}</span></div>`;
  }).join("");

  save();
  return { c, lv };
}
function bar(pct, color) { const u = document.createElement("div"); u.className = "u"; u.style.cssText = `width:${Math.min(100, pct)}%;background:${color}`; return u; }
function mark(cls, pct) { const m = document.createElement("div"); m.className = cls; m.style.left = pct + "%"; return m; }

// Advice sheet: reasons first, then where to send the next tasks.
function advise(r) {
  const T = t(), left = r.c.left, mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  $("mt").textContent = T.advTitle[r.lv];
  const parts = [T.advDay(left)];
  $("mb").textContent = parts.join(" ") + " " + T.advTail;
  $("routes").innerHTML = T.routes.map((x, i) =>
    `<div class="route"><b>${x[0]} → ${x[1]}</b><p>${x[2]}</p>` +
    `<a href="${LINKS[i][0]}" target="_blank" rel="noopener">${T.web}</a>` +
    (mobile ? `<a href="#" class="app" data-i="${i}">${T.open}</a>` : "") + `</div>`).join("");
  $("modal").classList.add("on");
}
$("routes").addEventListener("click", e => {
  const a = e.target.closest("a.app"); if (!a) return;
  e.preventDefault();
  const [web, scheme] = LINKS[+a.dataset.i];
  setTimeout(() => { if (!document.hidden) window.open(web, "_blank"); }, 1200); // fall back to web if the app is missing
  window.location.href = scheme;
});
const closeModal = () => $("modal").classList.remove("on");
$("close").onclick = closeModal;
$("x").onclick = closeModal;
document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });
$("modal").onclick = e => { if (e.target === $("modal")) $("modal").classList.remove("on"); };
$("adv").onclick = () => advise(render());

// Show the advice sheet once per level per day, only when the level rises.
function maybeAdvise(r, key) {
  if (r.lv > 0 && (S.seen[key] || 0) < r.lv) { S.seen[key] = r.lv; save(); advise(r); }
}
const clamp = v => Math.round(Math.max(0, Math.min(100, parseFloat(v) || 0)) * 100) / 100;
function setUsed(v) { S.used = clamp(v); S.ts = Date.now(); const r = render(); push(); maybeAdvise(r, r.c.ws + "-" + r.c.idx); }
$("save").onclick = () => setUsed($("used").value);
$("used").onkeydown = e => { if (e.key === "Enter") setUsed($("used").value); };
app.querySelectorAll("button[data-d]").forEach(b => { b.onclick = () => setUsed(S.used + Number(b.dataset.d)); });
// Custom amount: type a number, then press - to subtract it or + (or Enter) to add it.
function custom(sign) {
  const v = Math.abs(parseFloat($("cv").value));
  if (!(v > 0)) { $("cv").focus(); return; }
  setUsed(S.used + sign * v); $("cv").value = "";
}
$("cm").onclick = () => custom(-1);
$("cp").onclick = () => custom(1);
$("cv").onkeydown = e => { if (e.key === "Enter") custom(1); };

// ---- Three-in-one card: Claude work account (from the planner itself) + Claude personal account + ChatGPT (both typed in by hand until they get their own reader).
// Every number is "% used"; the big number is what is LEFT this week. Nothing here changes the Claude plan above.
const AIS = [
  { k: "claude", name: "Claude 公司", url: "https://claude.ai/new" },
  { k: "claudep", name: "Claude 个人", url: "https://claude.ai/new" },
  { k: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/" },
];
const num = v => v === null || v === undefined || v === "" || !isFinite(parseFloat(v)) ? null : Math.max(0, Math.min(100, parseFloat(v)));
const escH = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hm = x => new Date(x).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
function aiData(k) {
  if (k === "claude") {
    const s = S.sess, t = s && s.reset ? Date.parse(s.reset) : NaN, fresh = s && !(isFinite(t) && t <= Date.now());
    return { wk: S.used, s5: fresh ? s.used : null, r5: s ? (fresh ? (isFinite(t) ? hm(t) + " 重置" : "") : "已重置") : "",
      rw: `${new Date(2024, 0, 7 + (S.dow || 7)).toLocaleDateString("zh-CN", { weekday: "short" })} ${String(S.hh).padStart(2, "0")}:${String(S.mm).padStart(2, "0")} 重置`, auto: true };
  }
  const a = (S.ai && S.ai[k]) || {};
  return { wk: num(a.wk), s5: num(a.s5), r5: a.r5 ? a.r5 + " 重置" : "", rw: a.rw ? a.rw + " 重置" : "", at: a.at || 0 };
}
function aiLevel(d) {
  const xs = [d.wk, d.s5].filter(x => x !== null);
  if (!xs.length) return { cls: "", txt: "未填", color: "var(--mute)" };
  const m = Math.max(...xs);
  return m >= 100 ? { txt: "已用完", color: "var(--bad)" } : m >= 80 ? { txt: "快用完", color: "var(--warn)" } : { txt: "可用", color: "var(--ok)" };
}
const meter = (u, color) => u === null ? "" : `<div class="mini"><i style="width:${u}%;background:${color}"></i></div>`;
function drawTrio() {
  const g = $("trioGrid"); if (!g) return;
  g.innerHTML = AIS.map(a => {
    const d = aiData(a.k), lv = aiLevel(d);
    const big = d.wk !== null ? `${fmt(100 - d.wk)}%` : d.s5 !== null ? `${fmt(100 - d.s5)}%` : "—";
    const bigT = d.wk !== null ? "本周剩余" : d.s5 !== null ? "5 小时剩余" : "还没填数字";
    const when = d.auto ? "随规划器更新" : d.at ? "更新于 " + new Date(d.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
    return `<div class="ai" data-k="${a.k}">
      <div class="nm"><span class="dot" style="background:${lv.color}"></span>${a.name}<span class="st" style="color:${lv.color}">${lv.txt}</span></div>
      <div class="ln">${bigT}</div><div class="big">${big}</div>
      <div class="ln">5 小时：${d.s5 !== null ? "已用 " + fmt(d.s5) + "%" : "—"}${d.r5 ? " · " + escH(d.r5) : ""}</div>${meter(d.s5, lv.color)}
      <div class="ln">本周：${d.wk !== null ? "已用 " + fmt(d.wk) + "%" : "—"}${d.rw ? " · " + escH(d.rw) : ""}</div>${meter(d.wk, lv.color)}
      ${when ? `<div class="ln">${when}</div>` : ""}
      <div class="acts"><a href="${a.url}" target="_blank" rel="noopener">打开</a>${d.auto ? "" : `<button type="button" data-edit="${a.k}">改数字</button>`}</div>
    </div>`;
  }).join("");
}
let aiK = "";
function openAiEdit(k) {
  aiK = k; const a = (S.ai && S.ai[k]) || {};
  $("aiEditT").textContent = (AIS.find(x => x.k === k) || {}).name + " 用量";
  $("ai5").value = a.s5 ?? ""; $("ai5r").value = a.r5 || ""; $("aiw").value = a.wk ?? ""; $("aiwr").value = a.rw || "";
  $("aiEdit").hidden = false; $("ai5").focus();
}
function saveAi(clear) {
  if (!aiK) return;
  S.ai = { ...(S.ai || {}) };
  S.ai[aiK] = clear ? {} : { s5: num($("ai5").value), r5: $("ai5r").value.trim().slice(0, 30), wk: num($("aiw").value), rw: $("aiwr").value.trim().slice(0, 30), at: Date.now() };
  S.aiAt = Date.now(); save(); drawTrio(); push();
  $("aiEdit").hidden = true; aiK = "";
}
$("trioGrid").addEventListener("click", e => { const b = e.target.closest("[data-edit]"); if (b) openAiEdit(b.dataset.edit); });
$("aiSave").onclick = () => saveAi(false);
$("aiClear").onclick = () => saveAi(true);
$("aiCancel").onclick = () => { $("aiEdit").hidden = true; aiK = ""; };
$("aiEdit").addEventListener("keydown", e => { if (e.key === "Enter" && e.target.tagName === "INPUT") saveAi(false); });

// Settings
function fillDays() {
  const sel = $("dow"); sel.innerHTML = "";
  for (let i = 1; i <= 7; i++) {  // 2024-01-07 is a Sunday, so day i gives weekday i % 7
    const o = document.createElement("option"); o.value = i % 7;
    o.textContent = new Date(2024, 0, 7 + i).toLocaleDateString(S.lang === "zh" ? "zh-CN" : "en-US", { weekday: "long" });
    sel.append(o);
  }
  sel.value = S.dow;
}
$("apply").onclick = () => {
  S.dow = +$("dow").value; S.hh = Math.min(23, +$("hh").value || 0); S.mm = Math.min(59, +$("mm").value || 0);
  S.wreset = ""; S.ts = Date.now(); render(); push();   // reset changed by hand: the extension's reset text is stale
};

// Mini window: opens a small independent popup that (input + gauge, dark).
// It reads the same saved data, so update the numbers in the main window and the popup follows.
// The popup does not depend on the main window staying open.
// Open a popup of w x h at (x, y), clamped so it always stays fully on screen.
function popupAt(url, name, w, h, x, y) {
  const L = screen.availLeft || 0, T = screen.availTop || 0;
  x = Math.max(L, Math.min(x, L + screen.availWidth - w - 10));
  y = Math.max(T, Math.min(y, T + screen.availHeight - h - 10));
  return window.open(url, name, `popup=yes,width=${w},height=${h},left=${Math.round(x)},top=${Math.round(y)}`);
}
// Small dark popup window; the main window closes so only one window is left.
function popupMini() {
  const w = 300, h = 380;
  const p = popupAt(location.pathname + "?mini=1", "usage-mini",
    w, h, (screen.availLeft || 0) + screen.availWidth - w - 20, (screen.availTop || 0) + screen.availHeight - h - 60);
  if (!p) { alert(t().popupBlocked); return; }
  window.close(); // replace the big window with the mini one (works in an installed app window)
}
$("mini").onclick = popupMini;  // opens the small dark popup and closes the main window

$("hh").value = S.hh; $("mm").value = S.mm; fillDays(); render();
// Keep the mini popup in sync: reload state whenever another window saves.
window.addEventListener("storage", e => {
  if (e.key !== KEY || !e.newValue) return;
  try { Object.assign(S, JSON.parse(e.newValue)); S.lang = "zh"; render(); } catch (err) { /* ignore bad data */ }
});
if (IS_MINI) {  // in the popup, the same button goes back to the full window
  $("mini").textContent = "展开";
  $("mini").title = "回到完整窗口";
  $("mini").onclick = () => {  // reopen the medium window right where the mini one is
    const w = 500, h = 340;
    const p = popupAt(location.pathname, "usage-main", w, h, window.screenX + 300 - w, window.screenY);
    if (!p) { alert(t().popupBlocked); return; }
    window.close();
  };
}
// ---- Optional sync between devices through a private (unlisted) GitHub Gist.
// Needs a classic token with only the "gist" permission. The token is kept in this browser only, never in the Gist.
// Newest change wins (compared by S.ts). Without a token nothing here runs.
const TOK = "cup.tok", GID = "cup.gist", GDESC = "claude-usage-planner-sync", GFILE = "usage.json";
const lsGet = k => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
const lsSet = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* ignore */ } };
const gh = (path, opt = {}) => fetch("https://api.github.com" + path, { ...opt, headers: {
  Accept: "application/vnd.github+json", Authorization: "Bearer " + lsGet(TOK), "Content-Type": "application/json" } });
const setSt = m => { const el = $("syncst"); if (el) el.textContent = m; };
const hhmm = () => new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const syncErr = e => "同步失败：" + (/^40[13]$/.test(e.message) ? "令牌无效或没有 gist 权限" : "网络或令牌有问题");
// Gist format: weekly_usage is the explicit weekly field; `used` is a legacy mirror (older planner copies / older extension versions read it).
// weekly_reset is the reset text the extension saw on the usage page (informational; dow/hh/mm are what the planner uses).
// ai / ai_at: the Claude-personal and ChatGPT numbers typed into the three-in-one card (newest ai_at wins; independent of ts).
// session_usage / session_reset / session_at: the 5-hour session written by the extension (1.8.0); the planner only carries them along so a push never erases them.
const payload = () => JSON.stringify({ weekly_usage: S.used, used: S.used, dow: S.dow, hh: S.hh, mm: S.mm, ts: S.ts, ...(S.wreset ? { weekly_reset: S.wreset } : {}),
  ...(S.sess ? { session_usage: S.sess.used, session_reset: S.sess.reset, session_at: S.sess.at } : {}),
  ...(S.ai ? { ai: S.ai, ai_at: S.aiAt || 0 } : {}) });
function readAi(d) {
  if (!d || !d.ai || typeof d.ai !== "object" || !(+d.ai_at > (S.aiAt || 0))) return false;
  S.ai = d.ai; S.aiAt = +d.ai_at; return true;
}
// 5-hour session from the Gist -> S.sess, newest reading wins. Shown on its own line; never touches the weekly plan.
function readSession(d) {
  const u = d && parseFloat(d.session_usage), at = d && +d.session_at || 0;
  if (!isFinite(u) || u < 0 || u > 100) return false;
  if (S.sess && S.sess.at >= at) return false;
  S.sess = { used: u, reset: typeof d.session_reset === "string" ? d.session_reset : null, at }; return true;
}
function drawSession() {
  const el = $("sess"); if (!el) return;
  const s = S.sess, t = s && s.reset ? Date.parse(s.reset) : NaN, now = Date.now();
  const hm = x => new Date(x).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  el.hidden = !s;
  if (!s) return;
  const stale = isFinite(t) && t <= now;
  el.classList.toggle("stale", stale);
  el.textContent = stale ? `5 小时窗口：${hm(t)} 已重置，下次读取后更新` : `5 小时窗口：已用 ${fmt(s.used)}%` + (isFinite(t) ? ` · ${hm(t)} 重置` : "");
}
const readWeekly = d => { const v = [d && d.weekly_usage, d && d.used].find(x => x !== null && x !== "" && isFinite(parseFloat(x))); return v === undefined ? NaN : parseFloat(v); };  // new field first, old `used` as fallback
async function ensureGist() {  // find the sync Gist (so a second device reuses it) or create it
  let id = lsGet(GID); if (id) return id;
  const r = await gh("/gists?per_page=100"); if (!r.ok) throw new Error(r.status);
  const found = (await r.json()).find(g => g.description === GDESC && g.files && g.files[GFILE]);
  if (found) id = found.id;
  else {
    if (!S.ts) S.ts = Date.now();
    const c = await gh("/gists", { method: "POST", body: JSON.stringify({ description: GDESC, public: false, files: { [GFILE]: { content: payload() } } }) });
    if (!c.ok) throw new Error(c.status);
    id = (await c.json()).id;
  }
  lsSet(GID, id); return id;
}
async function pushNow(id) {
  const r = await gh("/gists/" + id, { method: "PATCH", body: JSON.stringify({ files: { [GFILE]: { content: payload() } } }) });
  if (!r.ok) throw new Error(r.status);
}
let syncing = false, pushTimer = 0;
async function pull() {
  if (!lsGet(TOK) || syncing) return;
  syncing = true;
  try {
    const id = await ensureGist();
    const r = await gh("/gists/" + id); if (!r.ok) throw new Error(r.status);
    const f = (await r.json()).files[GFILE];
    const d = f && JSON.parse(f.content);
    if (readSession(d)) { drawSession(); save(); }
    if (readAi(d)) { drawTrio(); save(); }
    if (d && d.ts > (S.ts || 0) && isFinite(readWeekly(d))) {   // a Gist without any weekly number is ignored, never read as 0
      S.used = clamp(readWeekly(d)); S.wreset = typeof d.weekly_reset === "string" ? d.weekly_reset : ""; S.dow = +d.dow || 0; S.hh = +d.hh || 0; S.mm = +d.mm || 0; S.ts = d.ts;
      $("hh").value = S.hh; $("mm").value = S.mm; $("dow").value = S.dow;
      const r = render(); maybeAdvise(r, r.c.ws + "-" + r.c.idx);  // an update from the browser extension also triggers the advice sheet
    } else if (!d || d.ts < (S.ts || 0)) await pushNow(id);
    setSt("已同步 " + hhmm() + (S.ts ? " · 数据时间 " + new Date(S.ts).toLocaleTimeString("zh-CN", { hour12: false }) : ""));  // data time = when the number last changed (same as the Gist's ts)
  } catch (e) { setSt(syncErr(e)); } finally { syncing = false; }
}
function push() {  // wait a moment so quick taps on +1 become one upload
  if (!lsGet(TOK)) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try { await pushNow(await ensureGist()); setSt("已同步 " + hhmm()); } catch (e) { setSt(syncErr(e)); }
  }, 800);
}
$("syncon").onclick = () => {
  const v = $("tok").value.trim();
  if (v) { lsSet(TOK, v); lsSet(GID, ""); $("tok").value = ""; $("tok").placeholder = "令牌已保存"; }
  if (!lsGet(TOK)) { setSt("请先粘贴令牌"); return; }
  setSt("同步中…"); pull();
};
$("syncoff").onclick = () => { lsSet(TOK, ""); lsSet(GID, ""); $("tok").placeholder = "粘贴令牌"; setSt("已关闭同步（Gist 里的数据不会被删除）"); };
if (lsGet(TOK)) { $("tok").placeholder = "令牌已保存"; setSt("同步已开启"); }

// Layout mode follows the window size (large / medium); the CSS does the rest.
window.addEventListener("resize", () => window.cupMode());
setInterval(render, 60000);   // keep countdowns fresh
setInterval(pull, 20000);     // poll the Gist often enough that an extension update shows up within ~20 s (well under GitHub's rate limit)
document.addEventListener("visibilitychange", () => { if (!document.hidden) pull(); });
window.addEventListener("focus", pull);
pull(); // keep countdowns fresh
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  const had = !!navigator.serviceWorker.controller;  // reload once when a new version takes over, so updates apply by themselves
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) location.reload(); });
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
