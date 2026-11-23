"use strict";
// Pure daily-budget maths (no DOM, no chrome.*), shared by the toolbar badge and the popup. It mirrors calc() in ../app.js, so the numbers are
// exactly what the planner shows as "今天还能用 x%". If you change WEIGHTS in app.js, change it here too.
//   plan(used, resetAt, now)  -> everything the popup draws (budgets B, cum, left, dayUsed, pace, level, text, runOut ...)
//   badge(used, resetAt, now) -> { text, color, left, level } for the toolbar badge
// Colour level, by how much of TODAY'S budget is used (whole %): 0 green <= 50%, 1 yellow 51-70%, 2 red >= 71% (also when over budget);
// i.e. by what is left of today's budget: >= 50% left green, 30-49% yellow, < 30% red. (The planner page itself keeps its own 80% rule.)
(function (root) {
  const DAY = 864e5, WEIGHTS = [1, 1, 1, 1, 1, 1, 1];
  const COLORS = ["#0f8a6d", "#d98a00", "#c42746"];   // badge colours = --ok / --warn / --bad of the planner (light theme)
  const r6 = x => Math.round(x * 1e6) / 1e6;

  function weekStart(now, rs) {   // most recent weekly reset moment that is not in the future (local time)
    const d = new Date(now);
    d.setHours(rs.hh, rs.mm, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() - rs.dow + 7) % 7));
    if (d.getTime() > now) d.setDate(d.getDate() - 7);
    return d.getTime();
  }

  function plan(used, resetAt, now) {
    const rs = { dow: 1, hh: 0, mm: 0, ...(resetAt || {}) };   // planner default: Monday 00:00
    now = now == null ? Date.now() : now;
    const W = WEIGHTS, tot = W.reduce((x, y) => x + y, 0);
    const B = W.map(w => Math.floor(100 * w / tot));
    const bonus = 100 - B.reduce((x, y) => x + y, 0);
    B[6] += bonus;                                  // rounded-off remainder = day-7 bonus
    const ws = weekStart(now, rs);
    const idx = Math.min(6, Math.max(0, Math.floor((now - ws) / DAY)));
    const frac = Math.min(1, Math.max(0, ((now - ws) - idx * DAY) / DAY));
    const before = B.slice(0, idx).reduce((x, y) => x + y, 0);
    const cum = before + B[idx], left = cum - used;
    const dayUsed = Math.max(0, used - before), b = B[idx];
    const pct = b > 0 ? Math.round(r6(dayUsed / b) * 100) : 100;
    const level = left < 0 || pct > 70 ? 2 : pct > 50 ? 1 : 0;
    const elapsed = now - ws;
    const runOut = used > 0 && elapsed > 0.02 * 7 * DAY && elapsed * 100 / used < 7 * DAY ? ws + elapsed * 100 / used : null;   // when the quota would run out at the average rate so far
    const text = left >= 0 ? String(Math.floor(r6(left))) : "-" + Math.ceil(r6(-left));
    return { ws, idx, B, bonus, before, cum, daily: b, left, dayUsed, pace: before + b * frac, level, over: left < 0, text, runOut, used, now };
  }

  // Real per-day usage from the weekly history. hist = { ws, samples: [[t, used%], ...] } (one entry per CHANGE of the weekly number, current week only).
  // used at the end of day i = last sample before the end of that day, so a day's real usage = used(end of day) - used(start of day).
  // Usage that happened while nothing was reading is booked on the day it was first seen. Before the first sample of the week nothing is known:
  // those days are "none"; the first day with a sample counts from that sample ("partial"). Monday-start of the week is a known 0.
  //   per day: { i, b, state: "future" | "none" | "data", today, u, partial, debtIn, bal, level }
  //   bal    = used at the end of that day - cumulative budget up to and including it (the same thing the gauge shows as -left): > 0 over, < 0 left over
  //   debtIn = what the previous day ran over (red part at the bottom of this day's column)
  //   level  = 0/1/2 by (debtIn + u) / b with the 50 / 70 rule; 2 when bal > 0
  function days(hist, p) {
    const ws = p.ws, now = p.now, B = p.B;
    const S = hist && hist.ws === ws && Array.isArray(hist.samples) ? hist.samples.filter(x => Array.isArray(x) && isFinite(x[0]) && isFinite(x[1])).map(x => [+x[0], +x[1]]).sort((a, b) => a[0] - b[0]) : [];
    if (!S.length || S[S.length - 1][1] !== p.used) S.push([Math.max(now, S.length ? S[S.length - 1][0] : 0), p.used]);   // the live reading is the newest sample even if the background has not stored it yet
    if (S[0][0] < ws + DAY) S.unshift([ws - 1, 0]);                                                                       // weekly usage is 0 at the reset moment
    const before = t => { let v = null; for (const x of S) { if (x[0] < t) v = x[1]; else break; } return v; };
    const out = []; let cum = 0;
    for (let i = 0; i < 7; i++) {
      const b = B[i], dS = ws + i * DAY, dE = dS + DAY, prevCum = cum; cum += b;
      const d = { i, b, today: i === p.idx };
      if (dS > now) { out.push({ ...d, state: "future" }); continue; }
      const endV = before(Math.min(dE, now + 1)), startV = before(dS);
      if (endV === null) { out.push({ ...d, state: "none" }); continue; }
      const partial = startV === null, base = partial ? S[0][1] : startV;
      const u = Math.max(0, endV - base), bal = endV - cum;
      const balPrev = i === 0 ? 0 : startV === null ? null : startV - prevCum;
      const debtIn = balPrev === null ? 0 : Math.max(0, balPrev);
      const pct = b > 0 ? Math.round(r6((debtIn + u) / b) * 100) : 100;
      out.push({ ...d, state: "data", u, partial, debtIn, bal, level: bal > 0 || pct > 70 ? 2 : pct > 50 ? 1 : 0 });
    }
    return out;
  }

  function badge(used, resetAt, now) {
    const p = plan(used, resetAt, now);
    return { text: p.text, color: COLORS[p.level], left: p.left, level: p.level };
  }

  root.CUP_budget = { plan, days, badge, COLORS };
  if (typeof module !== "undefined") module.exports = root.CUP_budget;
})(typeof self !== "undefined" ? self : globalThis);
