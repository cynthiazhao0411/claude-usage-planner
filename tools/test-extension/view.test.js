"use strict";
// Pure state logic of the popup (extension/view.js): Weekly reading state vs. Gist sync state. No browser needed.
const path = require("path");
const V = require(path.resolve(__dirname, "../../extension/view.js"));
const route = require(path.resolve(__dirname, "../../extension/route.js"));
let failed = 0;
const check = (n, ok, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "\n      " + d : ""}`); };
const tab = (p, h, diag, injected = true) => ({ id: 1, path: p, hash: h, route: route(p, h), injected, diag });
const okDiag = (used, at = 1000) => ({ scanned: true, ok: true, used, reset: "Resets Monday 12:00 AM", resetAt: { dow: 1, hh: 0, mm: 0 }, at });
const plain = (p) => tab(p, "", { scanned: false, onUsagePage: false, at: 5000 });
const last = { used: 50, reset: "Resets Monday 12:00 AM", resetAt: { dow: 1, hh: 0, mm: 0 }, at: 500 };

// --- Weekly
let w = V.weekly({ tabs: [plain("/chat/abc"), tab("/new", "#settings/usage", okDiag(69)), plain("/new")] }, { token: "" });
check("W1 usage tab ok + two ordinary tabs + NO token -> Weekly ok 69 (token irrelevant, ordinary tabs do not override)", w.state === "ok" && w.used === 69 && w.live, JSON.stringify(w));
w = V.weekly({ tabs: [plain("/new"), tab("/new", "#settings/usage", okDiag(69)), tab("/settings/usage", "", okDiag(70, 2000))] }, {});
check("W2 two usage tabs ok -> newest reading wins", w.state === "ok" && w.used === 70, JSON.stringify(w));
w = V.weekly({ tabs: [tab("/new", "#settings/usage", { scanned: true, ok: false, reason: "没找到“每周”用量百分比" }), tab("/settings/usage", "", okDiag(69))] }, {});
check("W3 one usage tab failed, another ok -> ok (a failing tab does not hide a good one)", w.state === "ok" && w.used === 69);
w = V.weekly({ tabs: [tab("/new", "#settings/usage", { scanned: true, ok: false, reason: "没找到“每周”用量百分比" })] }, { weekly: last });
check("W4 usage tab scanned, nothing recognised -> failed, last good reading still returned", w.state === "failed" && w.used === 50 && /没找到/.test(w.msg), JSON.stringify(w));
w = V.weekly({ tabs: [plain("/new"), plain("/chat/x")] }, { weekly: last });
check("W5 only ordinary tabs -> not-ready (NOT ok / NOT failed), last reading kept", w.state === "not-ready" && w.used === 50 && /设置 → 用量/.test(w.msg) && !w.live);
w = V.weekly({ tabs: [] }, {});
check("W6 no claude.ai tab -> not-ready, no number", w.state === "not-ready" && w.used === undefined && /没有打开/.test(w.msg));
w = V.weekly({ tabs: [tab("/new", "", null, false)] }, {});
check("W7 tab without script -> not-ready (script not injected)", w.state === "not-ready" && /没有扩展脚本/.test(w.msg));
w = V.weekly(null, { weekly: last });
check("W8 still probing tabs -> reading (keeps last number)", w.state === "reading" && w.used === 50);
w = V.weekly({ tabs: [tab("/new", "#settings/usage", { scanned: false, at: 1 })] }, {});
check("W9 usage tab present, first scan not reported yet -> reading", w.state === "reading");
w = V.weekly({ tabs: [plain("/chat/abc")] }, { weekly: null, diag: okDiag(88) });
check("W10 a stale stored diag alone is not used as a live reading", w.state === "not-ready" && w.used === undefined);

// --- Sync
let s = V.sync({ token: "", gist: { state: "no-token", msg: "x", at: 1 } });
check("S1 no token -> 等待配置 Token", s.state === "no-token" && s.text === "等待配置 Token");
s = V.sync({ token: "t", gist: { state: "error", msg: "页面读取成功，但 Gist 写入失败：令牌无效或没有 gist 权限", detail: "令牌无效或没有 gist 权限", at: 2 } });
check("S2 token + write error -> 同步失败 with detail", s.state === "error" && s.text === "同步失败" && /令牌无效/.test(s.detail) && s.cls === "bad");
s = V.sync({ token: "t", gist: { state: "ok", msg: "已写入 Gist abc…", at: 3 } });
check("S3 ok -> 已同步", s.text === "已同步" && s.cls === "ok");
s = V.sync({ token: "t", gist: { state: "unchanged", msg: "…", at: 3 } });
check("S4 unchanged -> 已同步", s.text === "已同步" && /没变/.test(s.detail));
s = V.sync({ token: "t", gist: { state: "no-token", msg: "x", at: 1 } });
check("S5 stale no-token record but token now saved -> 等待同步 (not 等待配置 Token)", s.text === "等待同步");
s = V.sync({ token: "t", gist: { state: "skipped", msg: "x", at: 1 } });
check("S6 skipped (nothing read) -> 等待读取", s.text === "等待读取");
s = V.sync({ token: "t", gist: null });
check("S7 token, nothing attempted -> 等待首次同步", s.text === "等待首次同步");

console.log(failed ? `\n${failed} FAILED` : "\nall view cases passed"); process.exit(failed ? 1 : 0);
