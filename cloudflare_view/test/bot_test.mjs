// בדיקות הבוט: node cloudflare_view/test/bot_test.mjs (Node 22+, מסד SQLite בזיכרון, בלי רשת)
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url"; import { DatabaseSync } from "node:sqlite";
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gdbot-"));
fs.writeFileSync(path.join(TMP, "package.json"), '{"type":"module"}');
for (const f of ["core.js", "bot.js", "flow.js", "trade.js"]) fs.copyFileSync(path.join(SRC, f), path.join(TMP, f));
const C = await import(pathToFileURL(path.join(TMP, "core.js"))), B = await import(pathToFileURL(path.join(TMP, "bot.js")));
let n = 0, bad = 0; const eq = (m, a, b) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("FAIL", m, a, b); } };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

export function makeDb() {
  const q = new DatabaseSync(":memory:"); q.exec(fs.readFileSync(path.join(SRC, "schema.sql"), "utf8"));
  return { q, prepare: s => { const st = q.prepare(s); let a = []; return { bind(...x) { a = x; return this; }, first: async () => st.get(...a) ?? null,
    all: async () => ({ results: st.all(...a) }), run: async () => ({ meta: { changes: Number(st.run(...a).changes) } }) }; } };
}
let t = Date.parse("2026-12-29T21:20:00Z"), sent = [], tasks = [], clock = { is_open: false, timestamp: "2026-12-29T16:20:00-05:00" }, hook = `https://${C.HOST}/tg`, tgUp = true;
const db = makeDb(), cfg = { TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42", ALPACA_SWING_KEY_ID: "PKk", ALPACA_SWING_SECRET_KEY: "s" };
let onSleep = async () => {}; const tick = ms => new Promise(r => setTimeout(r, ms));
const deps = { db, cfg, now: () => t, later: p => tasks.push(p), sleep: async ms => { await onSleep(); await tick(20); t += ms; },
  fetch: async (u, o = {}) => {
    if (u.includes("api.telegram.org")) {
      const m = u.split("/").pop(); if (m === "getWebhookInfo") return { json: async () => ({ ok: true, result: { url: hook } }) };
      if (!tgUp) return { json: async () => ({ ok: false }) };
      sent.push([m, JSON.parse(o.body)]); return { json: async () => ({ ok: true, result: { message_id: 1 } }) };
    }
    if ((o.method || "GET") !== "GET") throw new Error("Alpaca must be GET only");
    const p = new URL(u).pathname;
    return { ok: true, json: async () => p.endsWith("/clock") ? clock : p.endsWith("/account") ? { equity: "1010", last_equity: "1000", cash: "5" } : p.endsWith("/history") ? {} : [] };
  } };
const post = (p, query, body, x = {}) => B.handleBot({ method: "POST", host: C.HOST, path: p, query, body: JSON.stringify(body), ip: "1", ...x }, deps);
const secret = await B.webhookSecret("tok");
const settle = async () => { while (tasks.length) await tasks.shift(); };
const update = async (u, s = secret) => { const r = await post("/tg", "", u, { tgSecret: s }); await tick(5); return r; };
const msg = (id, text, chat = 42) => ({ update_id: id, message: { chat: { id: chat }, text } });
const click = (id, from = 42) => ({ update_id: id, callback_query: { id: "cq" + id, from: { id: from }, data: "ok|aa" } });
async function laptop(extra = {}, key = "tok") {
  const at = t, e = new TextEncoder(), k = await crypto.subtle.importKey("raw", e.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const r = await post("/", "?t=bot", { at, sig: hex(await crypto.subtle.sign("HMAC", k, e.encode(`gd-bot-poll|${at}`))), ...extra }); return r && JSON.parse(r.body);
}
const count = s => sent.filter(x => JSON.stringify(x[1]).includes(s)).length;

eq("wrong secret", (await update(msg(1, "/link"), "x")).status, 401); eq("no secret", (await update(msg(1, "/link"), null)).status, 401);
await update(msg(2, "/link", 99)); await update(click(3, 99)); await settle(); eq("stranger ignored", sent.length, 0);
// מחשב כבוי
await update(msg(10, "/link")); await settle();
const tok = sent[0][1].text.match(/\?t=(\S+)/)[1]; eq("offline link", [sent.length, db.q.prepare("SELECT id FROM links").all().map(x => x.id)], [1, [await C.sha(tok)]]);
await update(msg(10, "/link")); await settle(); eq("telegram retry handled once", sent.length, 1);
await update(msg(11, "/plan")); await update(click(12)); await settle();
eq("offline order commands", [count("המחשב כבוי או לא מחובר, ולכן הפקודה"), sent[2][0], db.q.prepare("SELECT COUNT(*) AS n FROM updates WHERE state=0").get().n], [2, "answerCallbackQuery", 0]);
await update(msg(13, "/help")); await update(msg(14, "שלום")); await settle(); eq("help", [sent.length, count("/momentum")], [4, 1]);
await update(msg(15, "/summary")); await settle(); eq("summary", [count("סיכום יום מסחר"), count("+$10 (+1.00%)")], [1, 1]);
// מחשב דולק
eq("bad signature", await laptop({ wait: false }, "zzz"), null); eq("empty poll", (await laptop({ wait: false })).updates, []);
sent = []; await update(click(20)); let got = (await laptop({ wait: false })).updates; eq("delivered", got.map(u => u.update_id), [20]);
eq("accept once", [(await laptop({ accept: [20] })).accepted, (await laptop({ accept: [20] })).accepted], [[20], []]);
await settle(); eq("accepted: cloud silent", sent.length, 0); eq("not delivered again", (await laptop({ wait: false })).updates, []);
await update(click(20)); await settle(); eq("retry after accept", [(await laptop({ wait: false })).updates, sent.length], [[], 0]);
await update(msg(21, "/link")); eq("link goes to laptop", (await laptop({ wait: false })).updates.length, 1); await laptop({ accept: [21] }); await settle(); eq("no cloud link", sent.length, 0);
// הכתובת הראשית בענן: הקישור תמיד מהענן, גם כשהמחשב דולק
eq("main not moved", (await laptop({ wait: false })).main, "laptop"); db.q.exec("INSERT INTO state (key, value) VALUES ('main', 'cloud')");
sent = []; await update(msg(30, "/link")); await settle(); const l = await laptop({ wait: false }), mt = sent[0][1].text.match(/https:\/\/\S+/g);
eq("main moved: one cloud link", [l.main, l.updates, sent.length, mt.length, mt[0].startsWith("https://graham-daily.trade/?t=")], ["cloud", [], 1, 1, true]);
{ const h = (x = {}) => C.handle({ method: "GET", host: C.MAIN, secure: true, path: "/", query: "", cookie: "", origin: null, ua: "", ip: "9", body: "", ...x }, deps, "PAGE");
  eq("main: no link, no entry", (await h()).status, 401); const r = await h({ query: "?" + mt[0].split("?")[1] }), ck = r.headers["Set-Cookie"].split(";")[0]; eq("main: link approves", [r.status, (await h({ cookie: ck })).status], [302, 200]);
  eq("main: http refused", (await h({ secure: false, cookie: ck })).status, 403); eq("other host", (await h({ host: "x.graham-daily.trade", cookie: ck })).status, 404);
  eq("main: origin must match the address", [(await h({ method: "POST", path: "/api/x", cookie: ck, origin: `https://${C.HOST}` })).status, (await h({ method: "POST", path: "/api/x", cookie: ck, origin: "https://evil" })).status, (await h({ method: "POST", path: "/api/x", cookie: ck, origin: `https://${C.MAIN}` })).status !== 403], [403, 403, true]);
  eq("main: no bot endpoint", [await B.handleBot({ method: "POST", host: C.MAIN, path: "/tg", query: "", body: "{}", ip: "1", tgSecret: secret }, deps)], [null]); }
db.q.exec("DELETE FROM state WHERE key = 'main'"); sent = [];
// המחשב נפל אחרי שהפקודה נכנסה לתור: מתבטלת, ולא מבוצעת כשהוא חוזר
await update(click(22)); await settle(); eq("expired", [sent.length, (await laptop({ wait: false })).updates, (await laptop({ accept: [22] })).accepted], [1, [], []]);
// המתנה ארוכה מחזירה פקודה שהגיעה באמצע
let once = true; onSleep = async () => { if (once) { once = false; await update(click(23)); } }; eq("long poll", (await laptop()).updates.map(u => u.update_id), [23]); onSleep = async () => {}; await laptop({ accept: [23] }); await settle();
// סיכום אוטומטי
sent = []; eq("cron", [await B.summaryTick(deps), await B.summaryTick(deps), sent.length], ["sent", "sent before", 1]);
clock = { is_open: false, timestamp: "2026-12-30T16:05:00-05:00" }; eq("too early", await B.summaryTick(deps), "skip");
clock = { is_open: false, timestamp: "2026-12-25T16:20:00-05:00" }; eq("holiday", await B.summaryTick(deps), "skip");
clock = { is_open: false, timestamp: "2026-12-30T16:20:00-05:00" }; tgUp = false; eq("failed", await B.summaryTick(deps), "failed"); tgUp = true; eq("retried", await B.summaryTick(deps), "sent");
hook = ""; eq("bot on laptop", await B.summaryTick(deps), "off");
fs.rmSync(TMP, { recursive: true }); // התראות על הפוזיציות
{ const row = (o) => ({ ticker: "AAA", exit_state: "ok", exit_days_left: null, deadline_days: 200, deadline: "2027-07-01", gain: 0.1, swing: false, ...o });
  const ids = (id, o, on) => B.alertItems({ id }, { rows: [row(o)] }, on).map(x => x[0]);
  eq("quiet", ids("graham", {}), []); eq("momentum quiet", ids("momentum", { exit_state: "none" }), []);
  eq("no exit", ids("graham", { exit_state: "none" }), ["AAA:none"]); eq("expiring", [ids("graham", { exit_state: "expiring", exit_days_left: 9 }), ids("graham", { exit_state: "expiring", exit_days_left: 2 })], [["AAA:exp14"], ["AAA:exp3"]]);
  eq("graham dates", [30, 7, -1].map(d => ids("graham", { deadline_days: d })[0]), ["AAA:due30", "AAA:due7", "AAA:due"]); eq("target", ids("graham", { gain: 0.6 }), ["AAA:target"]);
  eq("swing due", [ids("swing", { swing: true, deadline_days: 0 }), ids("swing", { swing: true, deadline_days: 0 }, true), ids("swing", { swing: true, deadline_days: 2 })], [["AAA:due"], [], ["AAA:soon"]]);
  eq("no entry date", ids("graham", { deadline_days: null }), []); }
const files = {}, real = deps.fetch, pos = [{ symbol: "AAA", qty: "2", avg_entry_price: "10", current_price: "11", lastday_price: "11" }]; let ordersUp = true;
deps.fetch = async (u, o) => { const name = u.split("/").pop();
  if (u.includes("githubusercontent")) return { ok: name in files, json: async () => files[name], text: async () => files[name] };
  if (u.includes("/v2/positions")) return { ok: true, json: async () => pos };
  if (u.includes("/v2/orders") && !ordersUp) return { ok: false, status: 500 };
  return real(u, o); };
t = Date.parse("2026-12-30T14:40:00Z"); sent = []; db.q.exec("DELETE FROM state");
clock = { is_open: false, timestamp: "2026-12-30T09:40:00-05:00" }; eq("alerts closed", await B.alertTick(deps, 0, false), "closed"); clock.is_open = true;
ordersUp = false; eq("alerts retry", [await B.alertTick(deps, 0, false), sent.length], ["failed", 0]); ordersUp = true;
files["ratings_recent.json"] = { at: "2026-12-30T09:30:00Z", since: "2026-12-26", events: { AAA: [{ day: "2026-12-29", firm: "Firm", from: "Buy", to: "Hold", action: "down", target: 9, kind: "down" }], BBB: [{ day: "2026-12-29", firm: "F2", from: "", to: "Buy", action: "init", target: null, kind: "up" }] } };
eq("alerts sent", [await B.alertTick(deps, 0, false), count("AAA: אין פקודת יציאה"), count("הורדת דירוג"), sent.length], ["sent 2", 1, 1, 1]);
eq("alerts once a day", [await B.alertTick(deps, 0, true), sent.length, await B.alertTick(deps, 1, true)], ["sent before", 1, "no account"]);
clock.timestamp = "2026-12-31T09:40:00-05:00"; eq("no repeat next day", [await B.alertTick(deps, 0, false), sent.length], ["sent 0", 1]);
clock.timestamp = "2027-01-06T09:40:00-05:00"; eq("weekly repeat", [await B.alertTick(deps, 0, false), count("AAA: אין פקודת יציאה"), count("הורדת דירוג")], ["sent 1", 2, 1]);
clock.timestamp = "2027-01-14T09:40:00-05:00"; tgUp = false; eq("telegram down", [await B.alertTick(deps, 0, false), db.q.prepare("SELECT value FROM state WHERE key='alerts:swing'").get().value], ["send failed", "2027-01-06"]); tgUp = true;
eq("then sent", await B.alertTick(deps, 0, true), "sent 1");
ordersUp = false; clock.timestamp = "2027-01-15T09:40:00-05:00"; sent = []; await B.alertTick(deps, 0, true); eq("failure reported once", [count("לא הצלחתי לבדוק"), await B.alertTick(deps, 0, true), sent.length], [1, "sent before", 1]); ordersUp = true;
// ‏/ratings כשהמחשב כבוי: מידע בלבד
sent = []; files["swing_scan.json"] = { day: "2026-12-29", as_of: "2026-12-29", rows: [{ ticker: "BBB" }], momentum: { tickers: [] } }; files["tech_results.csv"] = "ticker,signal_kind\nCCC,x\n";
await update(msg(60, "/ratings")); await settle();
eq("cloud ratings", [sent.length, count("סווינג · AAA (מוחזקת)"), count("סווינג · BBB (מועמדת)"), count("reply_markup")], [1, 1, 1, 0]);
files["ratings_recent.json"].at = "2026-12-20T00:00:00Z"; await update(msg(61, "/ratings")); await settle(); eq("old ratings refused", count("אין בדיקה עדכנית"), 1);
eq("last closed day", ["2026-12-29T19:00:00Z", "2026-12-29T23:30:00Z", "2026-12-27T12:00:00Z", "2026-12-26T01:00:00Z"].map(x => C.lastClosed(Date.parse(x))), ["2026-12-28", "2026-12-29", "2026-12-24", "2026-12-24"]);
console.log(`${n - bad}/${n} passed`); process.exitCode = bad ? 1 : 0;
