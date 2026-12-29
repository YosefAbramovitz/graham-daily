// בדיקות הבוט: node cloudflare_view/test/bot_test.mjs (Node 22+, מסד SQLite בזיכרון, בלי רשת)
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url"; import { DatabaseSync } from "node:sqlite";
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gdbot-"));
fs.writeFileSync(path.join(TMP, "package.json"), '{"type":"module"}');
for (const f of ["core.js", "bot.js"]) fs.copyFileSync(path.join(SRC, f), path.join(TMP, f));
const C = await import(pathToFileURL(path.join(TMP, "core.js"))), B = await import(pathToFileURL(path.join(TMP, "bot.js")));
let n = 0, bad = 0; const eq = (m, a, b) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("FAIL", m, a, b); } };
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

export function makeDb() {
  const q = new DatabaseSync(":memory:"); q.exec(fs.readFileSync(path.join(SRC, "schema.sql"), "utf8"));
  return { q, prepare: s => { const st = q.prepare(s); let a = []; return { bind(...x) { a = x; return this; }, first: async () => st.get(...a) ?? null,
    all: async () => ({ results: st.all(...a) }), run: async () => ({ meta: { changes: Number(st.run(...a).changes) } }) }; } };
}
let t = Date.parse("2026-12-29T21:20:00Z"), sent = [], tasks = [], clock = { is_open: false, timestamp: "2026-12-29T16:20:00-05:00" }, hook = `https://${C.HOST}/tg`, tgUp = true;
const db = makeDb(), cfg = { TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42", ALPACA_SWING_KEY_ID: "k", ALPACA_SWING_SECRET_KEY: "s" };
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
fs.rmSync(TMP, { recursive: true }); console.log(`${n - bad}/${n} passed`); process.exitCode = bad ? 1 : 0;
