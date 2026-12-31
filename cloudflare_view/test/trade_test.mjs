// בדיקות המסחר בענן: node cloudflare_view/test/trade_test.mjs (Node 22+, בלי רשת; אלפקה וטלגרם מדומים)
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url"; import { DatabaseSync } from "node:sqlite";
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gdtrade-"));
fs.writeFileSync(path.join(TMP, "package.json"), '{"type":"module"}');
for (const f of ["core.js", "bot.js", "flow.js", "trade.js"]) fs.copyFileSync(path.join(SRC, f), path.join(TMP, f));
const load = f => import(pathToFileURL(path.join(TMP, f))), C = await load("core.js"), B = await load("bot.js"), T = await load("trade.js"), F = await load("flow.js");
let n = 0, bad = 0; const eq = (m, a, b) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("FAIL", m, JSON.stringify(a), JSON.stringify(b)); } };

const q = new DatabaseSync(":memory:"); q.exec(fs.readFileSync(path.join(SRC, "schema.sql"), "utf8"));
const db = { prepare: s => { const st = q.prepare(s); let a = []; return { bind(...x) { a = x; return this; }, first: async () => st.get(...a) ?? null, all: async () => ({ results: st.all(...a) }), run: async () => ({ meta: { changes: Number(st.run(...a).changes) } }) }; } };
let t = Date.parse("2026-12-30T15:00:00Z"), tg = [], sentOrders = [], files = {}, X, tasks = [], reject = null;
const id = i => `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`;
const reset = () => { sentOrders = []; reject = null; X = { open: true, day: "2026-12-30", cash: "10000", equity: "10000", pos: {}, orders: [], hist: [], px: { AAA: 100, BBB: 50, CCC: 20, "BRK.B": 400 }, n: 100, urls: new Set(), fill: true, slow: 0 }; };
reset();
const res = (o, status = 200) => ({ ok: status < 300, status, json: async () => o, text: async () => typeof o === "string" ? o : JSON.stringify(o) });
const cfg = { TELEGRAM_BOT_TOKEN: "tok", TELEGRAM_CHAT_ID: "42" }; for (const k of ["GRAHAM", "MOMENTUM", "SWING"]) { cfg[`ALPACA_${k}_KEY_ID`] = "PKk"; cfg[`ALPACA_${k}_SECRET_KEY`] = "s"; }
let tgUp = true;
const deps = { trade: T, db, cfg, now: () => t, later: p => tasks.push(p), sleep: async ms => { t += ms; },
  fetch: async (u, o = {}) => {
    const url = new URL(u), p = url.pathname, m = o.method || "GET";
    if (url.host === "api.telegram.org") { if (!tgUp) return res({ ok: false }); tg.push([p.split("/").pop(), JSON.parse(o.body)]); return res({ ok: true, result: { message_id: 7 } }); }
    if (url.host === "raw.githubusercontent.com") { const f = files[p.split("/").pop()]; return f ? res(f) : res("", 404); }
    X.urls.add(url.host);
    if (p === "/v2/clock") return res({ is_open: X.open, timestamp: X.day + "T10:00:00-05:00" });
    if (p === "/v2/account") return res({ equity: X.equity, cash: X.cash, buying_power: X.cash, last_equity: X.equity, status: "ACTIVE" });
    if (p === "/v2/stocks/trades/latest") return res({ trades: Object.fromEntries(url.searchParams.get("symbols").split(",").filter(s => X.px[s]).map(s => [s, { p: X.px[s] }])) });
    if (p === "/v2/positions") return res(Object.values(X.pos));
    if (p.startsWith("/v2/positions/")) { const s = decodeURIComponent(p.slice(14)); if (!X.pos[s]) return res({ message: "none" }, 404); if (m === "DELETE") { if (X.orders.some(x => x.symbol === s)) return res({ message: "held" }, 403); sentOrders.push(["CLOSE", s]); delete X.pos[s]; return res({ status: "accepted" }); } return res(X.pos[s]); }
    if (p === "/v2/orders" && m === "GET") return res(url.searchParams.get("status") === "open" ? X.orders.filter(x => !(x.slow && X.slow-- <= 0)) : X.hist);
    if (p === "/v2/orders") { const b = JSON.parse(o.body); const why = reject && reject(b); if (why) return res({ message: why }, 422); sentOrders.push(["POST", b]); const x = { ...b, id: id(++X.n), status: "accepted" }; if (!X.fill) X.orders.push(x); return res(x); }
    const i = X.orders.findIndex(x => x.id === p.split("/").pop());
    if (m === "DELETE") { if (i < 0) return res({}, 404); sentOrders.push(["CANCEL", X.orders[i].symbol]); X.orders.splice(i, 1); return res({}, 200); }
    return i < 0 ? res({ status: "filled", symbol: "ZZZ" }) : res(X.orders[i]);
  } };
const swingRow = (s, k, quality = 2) => ({ ticker: s, rank: k, close: X.px[s.replace("-", ".")], stop_dist: 5, quality, rsi: 30 });
files["swing_scan.json"] = { day: "2026-12-29", as_of: "2026-12-29", market_ok: true, rows: [swingRow("AAA", 1), swingRow("BRK-B", 2, 3), swingRow("CCC", 3, 0)],
  momentum: { asof: "2026-11-30", ref: "2026-08-31", rows: Array.from({ length: 20 }, (_, i) => ({ ticker: `M${i}`, rank: i + 1, ret: 0.5 })), tickers: ["M0"] } };
files["tech_results.csv"] = "ticker,signal_kind,momentum_12_1,value_rank,atr_pct\nAAA,x,0.2,1,2\nBBB,פסילה,0.4,2,2\nCCC,x,-0.1,3,2\n";

// ---------- הבקשות מהמסך ----------
const cookie = "a".repeat(64); q.prepare("INSERT INTO devices (id, name, ip, first_seen, last_seen) VALUES (?, 'x', '1', ?, ?)").run(await C.sha(cookie), t, t);
const call = async (path_, body, x = {}) => { const [p, s] = path_.split("?"), r = await C.handle({ method: body ? "POST" : "GET", host: C.HOST, secure: true, path: p, query: s ? "?" + s : "", cookie: `gd_device=${cookie}`, origin: `https://${C.HOST}`, ua: "", ip: "1", body: JSON.stringify(body || {}), ...x }, deps, "p"); let j; try { j = JSON.parse(r.body); } catch { j = null; } return [r.status, j]; };
eq("switch off", (await call("/api/trade/plan?acct=swing", { confirm: "BUY", tickers: ["AAA"] }))[0], 403); eq("nothing sent", sentOrders, []);
eq("view: off", (await call("/api/view?acct=swing"))[1].trading, false); eq("minute off", await F.minuteTick(deps), "off");
await T.putState(deps, "trade", "cloud"); eq("view: on", (await call("/api/view?acct=swing"))[1].trading, true);
const buy = { confirm: "BUY", tickers: ["AAA", "BRK.B"] };
eq("no device", (await call("/api/trade/plan?acct=swing", buy, { cookie: "" }))[0], 401); eq("other origin", (await call("/api/trade/plan?acct=swing", buy, { origin: "https://evil" }))[0], 403); eq("null origin", (await call("/api/trade/plan?acct=swing", buy, { origin: "null" }))[0], 403);
eq("GET never sends", (await call("/api/trade/plan?acct=swing", null))[0], 404); eq("no confirm", (await call("/api/trade/plan?acct=swing", { tickers: ["AAA"] }))[0], 400); eq("still nothing", sentOrders, []);
eq("plan view", (await call("/api/plan?acct=swing"))[1].plan.map(p => [p.ticker, p.qty, p.stop]), [["AAA", 10, 95], ["BRK.B", 5, 395]]);
let r = await call("/api/trade/plan?acct=swing", { confirm: "BUY", tickers: ["AAA", "CCC", "EVIL"] });
eq("only planned symbols", [r[0], sentOrders.length, sentOrders[0][1].symbol, sentOrders[0][1].order_class, sentOrders[0][1].stop_loss.stop_price, sentOrders[0][1].client_order_id.slice(0, 10)], [200, 1, "AAA", "oto", "95.00", "swing-AAA-"]);
X.fill = false; reset(); X.orders = [{ id: id(1), symbol: "AAA", side: "buy", status: "new" }]; eq("open order: not again", (await call("/api/trade/plan?acct=swing", { confirm: "BUY", tickers: ["AAA"] }))[1].rows, []); reset();
files["swing_scan.json"].day = "2026-12-24"; eq("old scan", (await call("/api/plan?acct=swing"))[1].plan, []); files["swing_scan.json"].day = "2026-12-29";
files["swing_scan.json"].market_ok = false; eq("market filter", (await call("/api/plan?acct=swing"))[1].plan, []); files["swing_scan.json"].market_ok = true;
eq("graham plan", (await call("/api/plan?acct=graham"))[1].plan.map(p => [p.ticker, p.qty, p.price, p.target]), [["AAA", 6, 100.5, 150.75]]);
// קנייה ידנית
const g = (b, a = "graham") => call(`/api/trade/buy?acct=${a}`, { confirm: "BUY", ticker: "AAA", entry: 100, qty: 3, ...b });
eq("buy", [(await g({}))[0], sentOrders[0][1].limit_price, sentOrders[0][1].take_profit.limit_price, sentOrders[0][1].time_in_force], [200, "100.00", "150.00", "gtc"]); reset();
eq("3% above", [(await g({ entry: 103 }))[0], (await g({ entry: 103.01 }))[0]], [200, 400]); reset();
eq("bad input", await Promise.all([{ qty: 1.5 }, { qty: 0 }, { qty: -3 }, { qty: "x" }, { entry: 0 }, { ticker: "A/../B" }, { confirm: "" }, { qty: 500 }].map(async b => (await g(b))[0])), Array(8).fill(400)); eq("wrong account", (await g({}, "swing"))[0], 400);
X.pos.AAA = { symbol: "AAA", qty: "1" }; eq("already held", (await g({}))[0], 400); eq("no quote", (await g({ ticker: "QQQ" }))[0], 502); eq("no buys", sentOrders, []);
// ביטול
reset(); X.orders = [{ id: id(1), symbol: "AAA", side: "buy", status: "new" }, { id: id(2), symbol: "BBB", side: "buy", status: "pending_cancel" }];
eq("cancel", [(await call("/api/trade/cancel?acct=swing", { confirm: "CANCEL", id: "../account" }))[0], (await call("/api/trade/cancel?acct=swing", { id: id(1) }))[0], (await call("/api/trade/cancel?acct=swing", { confirm: "CANCEL", id: id(2) }))[0], (await call("/api/trade/cancel?acct=swing", { confirm: "CANCEL", id: id(1) }))[0], sentOrders], [400, 400, 409, 200, [["CANCEL", "AAA"]]]);
// חידוש
reset(); X.pos.AAA = { symbol: "AAA", qty: "3.5", avg_entry_price: "90", current_price: "100" }; X.orders = [{ id: id(1), symbol: "AAA", side: "sell", status: "new" }, { id: id(2), symbol: "BBB", side: "sell", status: "new" }];
const renew = (b = {}, a = "graham") => call(`/api/trade/renew?acct=${a}`, { confirm: "RENEW", ticker: "AAA", ...b });
eq("renew", [(await renew())[1].target, sentOrders.map(x => x[1].symbol || x[1]), sentOrders[1][1].qty, sentOrders[1][1].limit_price], [135, ["AAA", "AAA"], "3", "135.00"]);
sentOrders = []; eq("renew + stop", [(await renew({ use_stop: true }))[1].stop, sentOrders[0][1].order_class], [86.4, "oco"]);
sentOrders = []; X.pos.AAA.current_price = "140"; eq("above target", (await renew())[0], 400); X.pos.AAA.current_price = "100"; X.pos.AAA.qty = "0.7"; eq("fraction only", (await renew())[0], 400); eq("renew elsewhere", (await renew({}, "momentum"))[0], 400); eq("nothing cancelled", sentOrders, []);
X.pos.AAA.qty = "3"; X.orders = [{ id: id(1), symbol: "AAA", side: "sell", status: "new" }]; reject = () => "no"; r = await renew(); eq("rejected renewal says no exit order", [r[0], r[1].error.includes("בלי פקודת יציאה")], [502, true]);
// מכירת סווינג: קודם ביטול הסטופ
const entry = { id: id(50), symbol: "AAA", side: "buy", status: "filled", client_order_id: "swing-AAA-1", filled_at: "2026-11-20T15:00:00Z", submitted_at: "2026-11-20T15:00:00Z", filled_qty: "3" };
reset(); X.pos.AAA = { symbol: "AAA", qty: "3", avg_entry_price: "90", current_price: "100", lastday_price: "99" }; X.pos.BBB = { ...X.pos.AAA, symbol: "BBB" }; X.hist = [entry]; X.orders = [{ id: id(1), symbol: "AAA", side: "sell", status: "held" }];
eq("sell not swing", (await call("/api/trade/sell?acct=swing", { confirm: "SELL", ticker: "BBB" }))[0], 502); eq("sell other account", (await call("/api/trade/sell?acct=graham", { confirm: "SELL", ticker: "AAA" }))[0], 400);
eq("sell", [(await call("/api/trade/sell?acct=swing", { confirm: "SELL", ticker: "AAA" }))[0], sentOrders], [200, [["CANCEL", "AAA"], ["CLOSE", "AAA"]]]);

// מפתח שנדחה בחשבון אחד: מוצג איזה חשבון, ושאר הלשוניות נשארות
{ const f = deps.fetch; cfg.ALPACA_SWING_KEY_ID = "PKbad"; deps.fetch = (u, o = {}) => (o.headers || {})["APCA-API-KEY-ID"]?.endsWith("bad") ? res({}, 401) : f(u, o); reset();
  r = await call("/api/view?acct=swing"); eq("rejected key", [r[0], r[1].error.includes("של חשבון סווינג (401). הסוד לא מתאים"), r[1].accounts.map(a => a.equity), JSON.stringify(r[1]).includes("PKbad")], [200, true, [null, 10000, 10000], false]);
  cfg.ALPACA_SWING_KEY_ID = "AKbad"; eq("live key", (await call("/api/view?acct=swing"))[1].error.includes("מול החשבון האמיתי, וגם שם נדחה"), true); const all = Object.keys(cfg).filter(k => /KEY_ID/.test(k)); eq("prices use another key", (await call("/api/swing"))[1].quotes_ok, true); reset();
  cfg.ALPACA_GRAHAM_KEY_ID = "PKbad"; eq("third key", await C.alpacaData(deps, C.accounts(cfg)[0], "/v2/stocks/trades/latest?symbols=AAA"), { trades: { AAA: { p: 100 } } });
  cfg.ALPACA_MOMENTUM_KEY_ID = "PKbad"; eq("all rejected", await C.alpacaData(deps, C.accounts(cfg)[0], "/v2/stocks/trades/latest?symbols=AAA").catch(e => e.message.includes("401")), true);
  for (const k of all) if (k !== "ALPACA_SWING_KEY_ID") cfg[k] = "PKk";
  eq("orders never use another key", [(await call("/api/trade/plan?acct=swing", { confirm: "BUY", tickers: ["AAA"] }))[1].rows, sentOrders], [[], []]);
  eq("other account loads", (await call("/api/view?acct=graham"))[1].error, undefined);
  eq("plan says why", (await call("/api/plan?acct=swing"))[1].reason.includes("סווינג · לייב (401)"), true); cfg.ALPACA_SWING_KEY_ID = "PKk"; deps.fetch = f; }

// ---------- טלגרם ----------
const secret = await B.webhookSecret("tok"); let uid = 0;
const upd = async u => { await B.handleBot({ method: "POST", host: C.HOST, path: "/tg", query: "", ip: "1", tgSecret: secret, body: JSON.stringify({ update_id: ++uid, ...u }) }, deps); while (tasks.length) await tasks.shift(); };
const msg = text => upd({ message: { chat: { id: 42 }, text } }), press = (data, from = 42) => upd({ callback_query: { id: "c", from: { id: from }, data, message: { message_id: 7, chat: { id: 42 } } } });
const keys = i => tg[i][1].reply_markup.inline_keyboard, ok = i => keys(i).at(-1)[0].callback_data, edits = () => tg.filter(x => x[0] === "editMessageText").map(x => x[1].text);
reset(); tg = []; await msg("/plan"); eq("/plan", [tg.length, keys(0).flat().length, tg[0][1].text.includes("סטופ 95")], [2, 4, true]);
const k = ok(0); await press(k, 99); eq("stranger", sentOrders, []);
await press(keys(0)[0][1].callback_data); eq("toggle", keys(tg.length - 1).at(-1)[0].text, "אשר (1)");
await Promise.all([press(k), press(k)]); await press(k); eq("double click sends once", sentOrders.map(x => x[1].symbol), ["AAA"]);
eq("result", [edits().some(x => x.includes("✅ AAA 10")), tg.at(-1)[1].text.includes("כבר טופל")], [true, true]);
await press(keys(1).at(-1)[1].callback_data); await press(ok(1)); eq("cancelled offer is dead", sentOrders.length, 1);
reset(); tg = []; await msg("/swing"); t += 7 * 36e5; await press(ok(0)); eq("expired offer", sentOrders, []); t -= 7 * 36e5;
await press("ok|" + "' OR 1=1 --"); await press("t|x|AAA"); await press("junk"); eq("junk", sentOrders, []);
// מומנטום: מכירות, ואחר כך קניות מהדקה הבאה
reset(); for (let i = 0; i < 20; i++) X.px[`M${i}`] = 10 + i; X.px.OLD = 10; X.pos = { OLD: { symbol: "OLD", qty: "100", current_price: "10" } }; X.cash = "9000"; tg = [];
X.open = false; await msg("/momentum"); await press(ok(0)); eq("closed market", [sentOrders, edits().at(-1).includes("השוק סגור")], [[], true]);
X.open = true; tg = []; await msg("/momentum"); X.fill = false; await press(ok(0)); eq("sells first", [sentOrders.length, sentOrders[0][1].side, sentOrders[0][1].symbol, sentOrders[0][1].qty], [1, "sell", "OLD", "100"]);
eq("waiting for the sale", [await T.jobTick(deps), sentOrders.length], [null, 1]); X.orders = []; X.pos = {}; X.cash = "10000"; X.fill = true;
eq("done not marked early", await T.getState(deps, "momentum_done"), undefined);
reject = b => b.symbol === "M3" && b.notional ? "asset is not fractionable" : null; const two = await Promise.all([T.jobTick(deps), T.jobTick(deps)]);
eq("buys once", [two.filter(Boolean).length, sentOrders.length, sentOrders[1][1].notional, sentOrders.find(x => x[1].symbol === "M3")[1].qty], [1, 21, "500.00", "38"]);
eq("month closed", [await T.getState(deps, "momentum_done"), (await T.planFor(deps, "momentum")).plan], ["2026-12", []]);
q.exec("DELETE FROM state WHERE key='momentum_done'"); reset(); for (let i = 0; i < 20; i++) X.px[`M${i}`] = 10 + i; X.px.OLD = 10; X.pos = { OLD: { symbol: "OLD", qty: "100", current_price: "10" } }; X.fill = false; await T.execute(deps, "momentum", ["OLD", "M0"]); t += 11 * 6e4;
r = await T.jobTick(deps); eq("sale never filled: no buys", [r.rows, r.note.includes("לא נשלחו"), sentOrders.length], [[], true, 1]);
files["swing_scan.json"].momentum.asof = "2026-10-30"; eq("old ranking", (await T.planFor(deps, "momentum")).plan, []); files["swing_scan.json"].momentum.asof = "2026-11-30";

// ---------- הודעת הבוקר ----------
const morning = async () => { const out = []; for (let i = 0; i < 12; i++) out.push(await F.minuteTick(deps)); return out; };
const setup = () => { reset(); for (let i = 0; i < 20; i++) X.px[`M${i}`] = 10 + i; X.pos.AAA = { symbol: "AAA", qty: "3", avg_entry_price: "90", current_price: "100", lastday_price: "99", unrealized_plpc: "0.1" }; X.hist = [entry]; tg = []; t = Date.parse("2026-12-30T14:31:00Z"); };
files["ratings_recent.json"] = { at: "2026-12-30T09:30:00Z", since: "2026-12-26", checked: 1500, empty: 3, events: { AAA: [{ day: "2026-12-29", firm: "F", from: "Buy", to: "Hold", action: "down", target: 9, kind: "down" }] } };
setup(); X.open = false; eq("holiday", [await F.minuteTick(deps), tg.length], ["closed", 0]);
X.open = true; const stages = await morning(); eq("stages", stages.slice(0, 8), ["sell", "swing", "graham", "momentum", "ratings", "done", "sent before", "sent before"]);
const texts = tg.filter(x => x[0] === "sendMessage").map(x => x[1].text); eq("messages", [texts.filter(x => x.startsWith("סווינג - יום היציאה")).length, texts.filter(x => x.includes("בקשת מכירה: AAA")).length, texts.filter(x => x.startsWith("הבוקר של המסחר")).length, sentOrders], [1, 3, 1, []]);
X.orders = []; await press(ok(tg.findIndex(x => (x[1].text || "").startsWith("סווינג - יום")))); eq("sell button", sentOrders, [["CLOSE", "AAA"]]);
X.pos.AAA = { symbol: "AAA", qty: "3" }; sentOrders = []; await press(ok(tg.findIndex(x => (x[1].text || "").includes("גראהם · בקשת מכירה")))); eq("rating sell", sentOrders, [["CLOSE", "AAA"]]);
X.day = "2026-12-31"; t += 864e5; files["swing_scan.json"].day = "2026-12-30"; X.pos = {}; tg = []; await morning(); eq("next day: rating not repeated", tg.filter(x => (x[1].text || "").includes("בקשת מכירה")).length, 0);
X.day = "2027-01-04"; t = Date.parse("2027-01-04T14:31:00Z"); tgUp = false; tg = []; X.pos = {}; let fails = 0; for (let i = 0; i < 40; i++) try { await F.minuteTick(deps); } catch { fails++; } eq("telegram down: gives up", [fails > 0 && fails < 20, sentOrders.length], [true, 1]); tgUp = true;
eq("paper hosts only", [...X.urls].sort(), ["data.alpaca.markets", "paper-api.alpaca.markets"]);
// ---------- סווינג בחשבון אמיתי: אותם כללים, רק מה שהסווינג קנה ----------
{ t = Date.parse("2026-12-30T15:00:00Z"); files["swing_scan.json"].day = "2026-12-29"; reset(); X.day = "2026-12-30"; tg = []; q.exec("DELETE FROM offers");
  const hits = [], f = deps.fetch; deps.fetch = (u, o = {}) => { const url = new URL(u); if (url.host.endsWith("alpaca.markets")) hits.push([o.headers["APCA-API-KEY-ID"], url.host, o.method || "GET", url.pathname]); return f(u, o); };
  const paperPlan = (await call("/api/plan?acct=swing"))[1]; await F.offerPlan(deps, "swing"); const stale = tg.length - 1;
  hits.length = 0; cfg.ALPACA_SWING_KEY_ID = "AKlive"; const P = b => call("/api/trade/plan?acct=swing", { confirm: "BUY", tickers: ["AAA"], ...b }), S = (sym, b) => call("/api/trade/sell?acct=swing", { confirm: "SELL", ticker: sym, ...b });
  const lp = (await call("/api/plan?acct=swing"))[1]; eq("live: same plan as paper", [lp.plan, lp.live, paperPlan.live], [paperPlan.plan, true, false]);
  await press(ok(stale)); eq("live: old paper offer refused", sentOrders, []);
  eq("live: screen must say real money", [(await P({}))[1].rows, sentOrders], [[], []]);
  eq("live: buy", [(await P({ live: true }))[1].rows.map(x => x.ok), sentOrders.map(x => [x[1].symbol, x[1].qty, x[1].order_class, x[1].client_order_id.slice(0, 6)])], [[true], [["AAA", "10", "oto", "swing-"]]]);
  await T.putState(deps, "live_lock", String(t)); sentOrders = []; eq("live: one buy at a time", [(await P({ live: true }))[1].rows, sentOrders], [[], []]); q.exec("DELETE FROM state WHERE key = 'live_lock'");
  reset(); X.pos.AAA = { symbol: "AAA", qty: "3", avg_entry_price: "90", current_price: "100", lastday_price: "99" }; X.pos.BBB = { ...X.pos.AAA, symbol: "BBB" }; X.hist = [entry]; X.orders = [{ id: id(1), symbol: "BBB", side: "buy", status: "new" }];
  const v = (await call("/api/view?acct=swing"))[1]; eq("live: view", [v.live, v.rows.map(x => x.ticker), v.others, v.pending], [true, ["AAA"], 1, []]);
  eq("live: other holding not sold", [(await S("BBB", { live: true }))[0], sentOrders], [502, []]); eq("live: other order not cancelled", [(await call("/api/trade/cancel?acct=swing", { confirm: "CANCEL", id: id(1) }))[0], sentOrders], [400, []]);
  await T.executeRating(deps, { side: "sell", acct: "swing", sym: "BBB", live: true }); eq("live: rating sells only swing", sentOrders, []);
  eq("live: sale without flag", [(await S("AAA"))[0], sentOrders], [409, []]); eq("live: sale", [(await S("AAA", { live: true }))[0], sentOrders], [200, [["CLOSE", "AAA"]]]);
  tg = []; X.pos = {}; await F.offerPlan(deps, "swing"); eq("live: offer says real money", tg.at(-1)[1].text.includes("כסף אמיתי"), true); cfg.ALPACA_SWING_KEY_ID = "PKk"; sentOrders = []; await press(ok(tg.length - 1)); eq("back to paper: live offer refused", sentOrders, []);
  cfg.ALPACA_SWING_KEY_ID = "AKlive"; cfg.ALPACA_GRAHAM_KEY_ID = "AKg"; reset(); await g({}); await call("/api/plan?acct=momentum");
  eq("live: host by account", [hits.filter(h => h[1] === "api.alpaca.markets" && h[0] !== "AKlive").length, hits.filter(h => h[0] === "AKg" && h[1] === "api.alpaca.markets").length, hits.filter(h => h[0] === "AKlive" && h[1] === "paper-api.alpaca.markets").length, X.urls.has("api.alpaca.markets")], [0, 0, 0, false]);
  cfg.ALPACA_SWING_KEY_ID = cfg.ALPACA_GRAHAM_KEY_ID = "PKk"; deps.fetch = f; }
// ---------- מה היה אילו: קורא קובץ מוכן מהדלי ----------
{ const R = (s, x) => call("/api/replay" + s, null, x), days = ["2026-12-24", "2026-12-28", "2026-12-29"], got = []; t = Date.parse("2026-12-30T12:00:00Z");
  eq("replay: no bucket", (await R(""))[0], 503); let man = { day: "2026-12-29", prefix: "replay/p/", days };
  deps.r2 = { get: async k => { got.push(k); if (k === "replay/latest.json") return man && { json: async () => man }; const m = k.match(/^replay\/p\/(.*)\.json$/); return m && m[1] !== "2026-12-29" ? { body: JSON.stringify({ start: m[1] }) } : null; } };
  eq("replay: days", (await R(""))[1], { day: "2026-12-29", days, stale: false }); eq("replay: weekend", (await R("?start=2026-12-26"))[1], { start: "2026-12-28" });
  eq("replay: bad dates", await Promise.all(["2026-12-30", "2020-01-01", "x", "../v", "2026-12-26/../x", ""].map(async s => (await R("?start=" + encodeURIComponent(s)))[0])), Array(6).fill(400));
  eq("replay: file missing", (await R("?start=2026-12-29"))[0], 502); eq("replay: only its own files", got.every(k => k.startsWith("replay/")), true);
  got.length = 0; eq("replay: device needed", [(await R("", { cookie: "" }))[0], got.length], [401, 0]); t += 864e5 * 5; eq("replay: stale", (await R(""))[1].stale, true); man = null; eq("replay: not computed", (await R(""))[0], 503); }
console.log(`${n - bad}/${n} passed`); fs.rmSync(TMP, { recursive: true }); process.exitCode = bad ? 1 : 0;
