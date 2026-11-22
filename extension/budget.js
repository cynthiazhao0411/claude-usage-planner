"use strict";
// Pure daily-budget maths for the toolbar badge (no DOM, no chrome.*). It mirrors calc() / dayLevel() in ../app.js, so the badge shows
// exactly the number the planner shows as "今天还能用 x%" and the same traffic-light colour. If you change WEIGHTS in app.js, change it here too.
//   badge(used, resetAt, now) -> { text, color, left, level }
//     text   whole % left today (rounded DOWN); when over budget "-N" (rounded UP), same rule as the planner
//     level  by how much of TODAY'S budget is used (whole %): 0 green <= 50%, 1 yellow 51-70%, 2 red >= 71% (also when over budget)
//            i.e. by what is left of today's budget: >= 50% left green, 30-49% yellow, < 30% red.  (Badge only; the planner page keeps its own 80% rule.)
(function (root) {
  const DAY = 864e5, WEIGHTS = [1, 1, 1, 1, 1, 1, 1];
  const COLORS = ["#0f8a6d", "#d98a00", "#c42746"];   // = --ok / --warn / --bad in style.css
  const r6 = x => Math.round(x * 1e6) / 1e6;

  function weekStart(now, rs) {   // most recent weekly reset moment that is not in the future (local time)
    const d = new Date(now);
    d.setHours(rs.hh, rs.mm, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() - rs.dow + 7) % 7));
    if (d.getTime() > now) d.setDate(d.getDate() - 7);
    return d.getTime();
  }

  function badge(used, resetAt, now) {
    const rs = { dow: 1, hh: 0, mm: 0, ...(resetAt || {}) };   // planner default: Monday 00:00
    now = now == null ? Date.now() : now;
    const W = WEIGHTS, tot = W.reduce((x, y) => x + y, 0);
    const B = W.map(w => Math.floor(100 * w / tot));
    B[6] += 100 - B.reduce((x, y) => x + y, 0);   // rounded-off remainder = day-7 bonus
    const idx = Math.min(6, Math.max(0, Math.floor((now - weekStart(now, rs)) / DAY)));
    const before = B.slice(0, idx).reduce((x, y) => x + y, 0);
    const left = before + B[idx] - used;
    const dayUsed = Math.max(0, used - before), b = B[idx];
    const pct = b > 0 ? Math.round(r6(dayUsed / b) * 100) : 100, level = pct <= 50 ? 0 : pct <= 70 ? 1 : 2;
    const text = left >= 0 ? String(Math.floor(r6(left))) : "-" + Math.ceil(r6(-left));
    return { text, color: COLORS[level], left, level };
  }

  root.CUP_budget = { badge };
  if (typeof module !== "undefined") module.exports = root.CUP_budget;
})(typeof self !== "undefined" ? self : globalThis);
