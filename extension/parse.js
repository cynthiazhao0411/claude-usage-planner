"use strict";
// Reads the WEEKLY usage percentage from the usage page the user already has open. Read-only: no network calls, no internal endpoints.
// (1.7.0: this is now the FALLBACK; the first choice is usage-api.js, see background.js captureNow().)
//
// How it decides (label + DOM structure, never "first number" / "biggest number"):
//  1. Every displayed percentage ("65% used", or a role=progressbar) is a "meter".
//  2. A meter's ROW is the largest surrounding element that still holds exactly one percentage (and is short). That keeps the row's
//     title, "Resets ..." line and number together, and keeps other rows (Current session, Storage ...) out.
//  3. A row counts as weekly only if one of its own text blocks is, as a WHOLE label, a weekly title (typo tolerant, see weekKind):
//       English: "This week", "Weekly", "Weekly limits", "weeek", "weak" ...      Chinese/Japanese: "本周", "每周", "每一周", "周限额", "毎週" ...
//     or the row is titled "All models" / "所有模型" AND sits under a "Weekly limits" style heading (nearest heading before it).
//  4. Rows naming a session (Current session, 5-hour, 会话) or something else (Storage, Sonnet only ...) are never weekly.
//  5. If there is not exactly one distinct weekly value, nothing is returned as ok (the caller then writes nothing).
(function (root) {
  // ---- Weekly label matching (typo / language tolerant). A text block counts as a weekly title only as a WHOLE label.
  // English: filler words (this, your, usage, limits ...) are dropped and what is left must be a "week-like" word:
  //   week, weeks, weekly, wk, plus typos within edit distance 1-2 that still start with "w" (weeek, weak, weakly, wekly, weeky ...).
  // Chinese/Japanese: [本这每每一一整今毎]+周/週/星期/礼拜 (+ 用量/限额/额度 ...), e.g. 周, 本周, 每周, 每一周, 每週, 一周, 周限额, 今週, 毎週.
  const FILLER_EN = /^(?:this|current|each|every|per|your|the|a|one|whole|entire|all|of|usage|usages|limit|limits|quota|quotas|allowance|cap|caps|used|use|plan|total|rolling|remaining|left)$/;
  const SEVEN_DAY = /^(?:7|seven)[\s-]?(?:d|day|days)(?:\s+(?:limits?|usage|quota))?$/i;
  const WEEK_ZH = new RegExp("^(?:本|这|這|每一?|一|整|当前|目前|今|毎)?(?:个|個)?(?:周|週|星期|礼拜|禮拜|周期|週間)" +
    "(?:用量|使用量|使用情况|使用情況|限额|限額|限制|额度|額度|配额|配額|上限|用量限额|用量限制)?(?:\\(?7\\s*天\\)?)?$");
  const WEEK_ZH_BARE = /^(?:7\s*天|七天|7\s*日)(?:用量|限额|限制|额度)?$/;
  function lev(a, b) {
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  function weekWord(w) {
    if (!w || w[0] !== "w") return false;
    if (w === "wk" || w === "wks") return true;
    if (w.length < 3 || w.length > 9) return false;
    return lev(w, "week") <= 1 || lev(w, "weeks") <= 1 || lev(w, "weekly") <= 2 && w.length >= 5 || lev(w, "weekly") <= 1;
  }
  function weekEn(t) {
    const s = t.toLowerCase();
    if (SEVEN_DAY.test(s.trim())) return true;
    const toks = s.split(/[^a-z]+/).filter(Boolean);
    if (!toks.length) return false;
    const rest = toks.filter(x => !FILLER_EN.test(x));
    if (rest.length && rest.every(weekWord)) return true;
    return weekWord(rest.join(""));          // "wee kly" split by markup or a stray space
  }
  const WEEK_EN_PRESENT = t => /[a-z]/i.test(t) && weekEn(t.replace(/[^\x00-\x7f]+/g, " "));
  const ALLM = /^(?:all models|所有模型|全部模型)$/i;
  const ALLM_EN = /^all models$/i;
  const SESSION = /session|5[\s-]?hour|5\s*小时|会话/i;
  const OTHER = /sonnet|opus|haiku|claude code|design|storage|memory|context|extra usage|设计|存储|内存|上下文|额外用量/i;
  const RESET = /^(?:resets?\b|重置|将于|將於)|重置\s*$/i;
  const REMAIN = /remaining|left|剩余|还剩/i;
  const USED = /used|已用|已使用/i;
  const PCT_G = /(\d{1,3}(?:\.\d+)?)\s*%/g;
  // a meter text is only a number, optionally followed by "used" / "remaining"
  const METER = /^(\d{1,3}(?:\.\d+)?)\s*%(?:\s*(?:used|remaining|left|已用|已使用|剩余|还剩))?$/i;
  const MAX_ROW_TEXT = 220;

  const clean = s => (s || "").replace(/\s+/g, " ").trim();
  const skipTag = /^(script|style|noscript|template)$/i;

  function weekKind(t) {
    t = clean(t).replace(/[:：]\s*$/, "");
    if (WEEK_ZH.test(t) || WEEK_ZH_BARE.test(t)) return "zh";
    return WEEK_EN_PRESENT(t) ? "en" : null;
  }

  // Percentages shown inside el: text matches and progressbar values (aria-valuenow scaled to 0-100).
  function measures(el) {
    const texts = [], bars = [];
    let m; const s = el.textContent || ""; PCT_G.lastIndex = 0;
    while ((m = PCT_G.exec(s))) texts.push(parseFloat(m[1]));
    const pb = [...el.querySelectorAll('[role="progressbar"]')];
    if (el.getAttribute && el.getAttribute("role") === "progressbar") pb.push(el);
    for (const b of pb) {
      const now = parseFloat(b.getAttribute("aria-valuenow"));
      if (isFinite(now)) bars.push(now * 100 / (parseFloat(b.getAttribute("aria-valuemax")) || 100));
    }
    return { texts, bars };
  }
  const singleMeasure = ms => ms.texts.length <= 1 && ms.bars.length <= 1 &&
    !(ms.texts.length && ms.bars.length && Math.abs(ms.texts[0] - ms.bars[0]) > 1);

  // Own text of an element (adjacent text nodes joined, so "65" + "% used" written as two nodes still reads as one).
  const ownText = el => clean([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.nodeValue).join(""));

  function allElements(doc) {
    const body = doc.body || doc.documentElement;
    return [...body.querySelectorAll("*")].filter(e => !skipTag.test(e.tagName));
  }

  function findRows(doc) {
    const els = allElements(doc), body = doc.body || doc.documentElement, seeds = [];
    for (const e of els) {
      if (e.getAttribute("role") === "progressbar" && isFinite(parseFloat(e.getAttribute("aria-valuenow")))) { seeds.push(e); continue; }
      const t = clean(e.textContent);
      if (t.length > 40 || !METER.test(t)) continue;
      // innermost element that carries the whole meter text
      if ([...e.children].some(c => METER.test(clean(c.textContent)))) continue;
      seeds.push(e);
    }
    const rows = [];
    for (const seed of seeds) {
      let n = seed;
      if (!singleMeasure(measures(n))) continue;
      while (n.parentElement && n.parentElement !== body && n.parentElement !== doc.documentElement) {
        const p = n.parentElement;
        if (clean(p.textContent).length > MAX_ROW_TEXT || !singleMeasure(measures(p))) break;
        n = p;
      }
      if (!rows.some(r => r.el === n)) rows.push({ el: n });
    }
    return rows;
  }

  function describeRow(row) {
    const el = row.el, ms = measures(el);
    row.value = ms.texts.length ? ms.texts[0] : ms.bars[0];
    row.text = clean(el.textContent);
    const blocks = [el, ...el.querySelectorAll("*")].filter(e => !skipTag.test(e.tagName));
    row.titles = []; row.reset = ""; row.flags = { session: false, other: false, week: null, allm: false };
    for (const b of blocks) {
      const own = ownText(b);
      if (own && own.length <= 60 && !METER.test(own) && !/%/.test(own)) {
        const t = own.replace(/[:：]\s*$/, "");
        if (RESET.test(t)) { /* reset line, handled below */ }
        else if (SESSION.test(t)) row.flags.session = true;
        else if (weekKind(t)) row.flags.week = row.flags.week && row.flags.week !== weekKind(t) ? "mixed" : weekKind(t);
        else if (ALLM.test(t)) row.flags.allm = ALLM_EN.test(t) ? "en" : "zh";
        else if (OTHER.test(t)) row.flags.other = true;
        if (!RESET.test(t)) row.titles.push(t);
      }
      const full = clean(b.textContent);
      if (!row.reset && full.length <= 60 && RESET.test(full)) row.reset = full;
    }
    row.invert = REMAIN.test(row.text) && !USED.test(row.text);
    if (row.invert) row.value = 100 - row.value;
  }

  // Section headings that name a period ("Weekly limits", "Current session"), found outside every row.
  function headings(doc, rows) {
    const out = [];
    for (const e of allElements(doc)) {
      if (rows.some(r => r.el.contains(e))) continue;
      const own = ownText(e).replace(/[:：]\s*$/, "");
      if (!own || own.length > 40) continue;
      if (weekKind(own)) out.push({ el: e, period: "week", lang: weekKind(own) });
      else if (SESSION.test(own)) out.push({ el: e, period: "session" });
    }
    return out;
  }
  const before = (a, b) => !!(a.compareDocumentPosition(b) & 4);   // a precedes b in the document

  function classify(doc, rows) {
    rows.forEach(describeRow);
    const hs = headings(doc, rows);
    for (const r of rows) {
      const f = r.flags;
      r.period = null; r.lang = null;
      if (f.session) { r.period = f.week ? "mixed" : "session"; continue; }
      if (f.other || f.week === "mixed") continue;
      if (f.week) { r.period = "week"; r.lang = f.week; continue; }
      if (f.allm) {
        // "All models" only counts under a weekly heading: the nearest period heading before the row must be weekly,
        // nothing but that heading's own section may sit between, and no session row may sit between them.
        const prev = hs.filter(h => before(h.el, r.el)).pop();
        if (!prev || prev.period !== "week") continue;
        if (rows.some(o => o !== r && o.flags.session && before(prev.el, o.el) && before(o.el, r.el))) continue;
        let a = r.el; while (a && !a.contains(prev.el)) a = a.parentElement;
        if (!a || clean(a.textContent).length > 800) continue;
        r.period = "week"; r.lang = prev.lang;
      }
    }
  }


  // ---- Weekly reset time -> {dow (0=Sunday), hh, mm}. Only an ABSOLUTE weekday (or today/tomorrow, or a calendar date) plus a clock time counts.
  // "Resets Monday 12:00 AM", "Resets Fri 9:00 AM", "重置时间：周一 00:00", "周五 下午3:30 重置", "Resets tomorrow 9 AM", "Resets Dec 5, 9:00 AM".
  // Relative ("Resets in 3 days") or time-only ("Resets at 2:30 PM") texts return null, so the planner's own reset setting is kept.
  const EN_DAY = /\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/i;
  const EN_MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i;
  const ZH_DAY = /(?:周|週|星期|礼拜|禮拜)([一二三四五六日天])/;
  const DAYIDX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const ZHIDX = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
  const MONIDX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  function parseReset(text, now) {
    now = now || new Date();
    const s = clean(text);
    if (!s || /\bin\s+\d|\d\s*(?:days?|hours?|hrs?|minutes?|mins?)\b|(?:天|小时|分钟)\s*后|还有|剩余/i.test(s)) return null;   // relative
    let hh = null, mm = 0, m;
    if ((m = s.match(/(\d{1,2})(?:[:：](\d{2}))?\s*([ap])\.?\s*m\b\.?/i))) {              // 9:00 AM, 9 am, 12:00 a.m.
      hh = +m[1] % 12 + (m[3].toLowerCase() === "p" ? 12 : 0); mm = +(m[2] || 0);
      if (+m[1] < 1 || +m[1] > 12) return null;
    } else if ((m = s.match(/(上午|下午|晚上|凌晨|中午|早上|傍晚)?\s*(\d{1,2})\s*(?:[:：](\d{2})|点(?:\s*(\d{1,2})\s*分?)?|時(?:\s*(\d{1,2})\s*分?)?)/))) {
      hh = +m[2]; mm = +(m[3] || m[4] || m[5] || 0);
      if (/下午|晚上|傍晚/.test(m[1] || "") && hh < 12) hh += 12;
      if (/中午/.test(m[1] || "") && hh < 11) hh += 12;
      if (/凌晨|上午|早上/.test(m[1] || "") && hh === 12) hh = 0;
    } else if ((m = s.match(/(?:^|[^\d:])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/))) { hh = +m[1]; mm = +m[2]; }
    if (hh == null || hh > 23 || mm > 59) return null;
    let dow = null;
    const shift = n => (now.getDay() + n) % 7;
    if ((m = s.match(ZH_DAY))) dow = ZHIDX[m[1]];
    else if (/今天|今日/.test(s)) dow = shift(0);
    else if (/明天|明日/.test(s)) dow = shift(1);
    else if (/后天|後天/.test(s)) dow = shift(2);
    else if ((m = s.match(EN_DAY))) dow = DAYIDX[m[1].slice(0, 3).toLowerCase()];
    else if (/\btoday\b/i.test(s)) dow = shift(0);
    else if (/\btomorrow\b/i.test(s)) dow = shift(1);
    else if ((m = s.match(EN_MONTH)) || (m = null)) {
      if (m) {
        const mon = MONIDX[m[1].toLowerCase()], day = +m[2];
        let d = new Date(now.getFullYear(), mon, day);
        if (d.getTime() < now.getTime() - 2 * 864e5) d = new Date(now.getFullYear() + 1, mon, day);
        if (d.getMonth() === mon) dow = d.getDay();
      }
    }
    if (dow == null && (m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号號]/))) {
      const mon = +m[1] - 1, day = +m[2]; let d = new Date(now.getFullYear(), mon, day);
      if (d.getTime() < now.getTime() - 2 * 864e5) d = new Date(now.getFullYear() + 1, mon, day);
      if (d.getMonth() === mon) dow = d.getDay();
    }
    return dow == null ? null : { dow, hh, mm };
  }

  // Fallback when label and number sit in ONE text block ("Weekly: 65% used", "每周 65%"): the text without the number must be a whole weekly label.
  function inlineWeekly(doc) {
    const out = [];
    for (const e of allElements(doc)) {
      const t = clean(e.textContent);
      if (t.length > 80 || !t.includes("%")) continue;
      const pcts = t.match(PCT_G) || [];
      if (pcts.length !== 1) continue;
      const label = clean(t.replace(PCT_G, " ").replace(/\b(?:used|remaining|left)\b|已使用|已用|剩余|还剩/gi, " ").replace(/[:：·|•\-–—,，]+/g, " "));
      if (!label || SESSION.test(label) || OTHER.test(label) || RESET.test(label) || !weekKind(label)) continue;
      if ([...e.children].some(c => { const ct = clean(c.textContent); return (ct.match(PCT_G) || []).length === 1 && ct.length <= 80 && ct.length < t.length && weekKind(clean(ct.replace(PCT_G, " ").replace(/\b(?:used|remaining|left)\b|已使用|已用|剩余|还剩/gi, " ").replace(/[:：·|•\-–—,，]+/g, " "))); })) continue;
      out.push(e);
    }
    return out;
  }

  function parse(doc, now) {
    doc = doc || document;
    const rows = findRows(doc);
    classify(doc, rows);
    const valid = rows.filter(r => isFinite(r.value) && r.value >= 0 && r.value <= 100);
    // Diagnostics list only rows that are NOT session rows: Current Session text is never recorded or stored anywhere.
    const candidates = valid.filter(r => r.period !== "session" && r.period !== "mixed" && !r.flags.session).slice(0, 12)
      .map(r => ({ value: r.value, label: r.text.slice(0, 120), period: r.period, titles: r.titles.slice(0, 4) }));
    const base = { candidates, meters: valid.length };
    let weekly = valid.filter(r => r.period === "week");
    const en = weekly.filter(r => r.lang === "en");
    if (en.length) weekly = en;                       // English labels first; Chinese ones only when no English label matched
    const vals = [...new Set(weekly.map(r => Math.round(r.value * 100) / 100))];
    if (!vals.length) {
      const inl = inlineWeekly(doc), rowsI = [];
      for (const e of inl) {
        let n = e; while (n.parentElement && n.parentElement !== (doc.body || doc.documentElement) && clean(n.parentElement.textContent).length <= MAX_ROW_TEXT && singleMeasure(measures(n.parentElement))) n = n.parentElement;
        const row = { el: n }; describeRow(row); row.value = parseFloat((clean(e.textContent).match(PCT_G) && clean(e.textContent).match(/(\d{1,3}(?:\.\d+)?)\s*%/)[1])); if (REMAIN.test(clean(e.textContent)) && !USED.test(clean(e.textContent))) row.value = 100 - row.value;
        if (!row.flags.session && isFinite(row.value) && row.value >= 0 && row.value <= 100) rowsI.push(row);
      }
      const iv = [...new Set(rowsI.map(r => Math.round(r.value * 100) / 100))];
      if (iv.length === 1) { const r0 = rowsI[0]; return { ok: true, period: "week", used: iv[0], label: r0.text.slice(0, 120), reset: r0.reset, resetAt: parseReset(r0.reset, now), inline: true, ...base, meters: Math.max(base.meters, 1) }; }
      if (iv.length > 1) return { ok: false, reason: "找到多个不同的每周数字，无法确定用哪个：" + iv.join(" / "), ...base };
      return { ok: false, reason: "没找到“每周”用量百分比", ...base };
    }
    if (vals.length > 1) return { ok: false, reason: "找到多个不同的每周数字，无法确定用哪个：" + vals.join(" / "), ...base };
    const row = weekly.find(r => Math.round(r.value * 100) / 100 === vals[0]);
    return { ok: true, period: "week", used: vals[0], label: row.text.slice(0, 120), reset: row.reset, resetAt: parseReset(row.reset, now), ...base };
  }

  root.CUP_parse = parse;
  root.CUP_parseReset = parseReset;
  root.CUP_weekKind = weekKind;
  if (typeof module !== "undefined") { module.exports = parse; module.exports.parseReset = parseReset; module.exports.weekKind = weekKind; }
})(typeof window !== "undefined" ? window : globalThis);
