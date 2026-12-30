// מסחר מהענן: תוכניות, שליחה, ביטול, חידוש ומכירה. זהה ל-plans.py, momentum.py, exit_orders.py ולפעולות ב-app.py.
// גראהם ומומנטום תמיד בחשבונות נייר. הסווינג יכול להיות בחשבון אמיתי, ואז הכללים זהים,
// ומכירה או ביטול אפשריים רק למה שהסווינג קנה.
// כל פעולה כאן מגיעה מלחיצה מאושרת של המשתמש, במסך או בטלגרם. שום הוראה לא נשלחת לבד.
import { REPO_RAW, accounts, addDays, alpacaData, alpacaGet, base, flatten, isSwing, isTrading, lastClosed, num, swingEntries, swingScan, watchRows } from "./core.js";

export const TOP_N = 20, SWING_MAX = 15, GRAHAM_SLOTS = 15;
const RISK = 0.005, QRISK = { 0: 0, 1: 0.0025, 2: 0.005, 3: 0.01 }, MAX_POS = 0.2, MAX_GAP = 0.2, MIN_TRADE = 1, DRIFT = 0.02, TARGET = 0.5, ABOVE_MARKET = 0.03;
const OPEN = new Set(["new", "accepted", "pending_new", "partially_filled", "held", "accepted_for_bidding", "calculated", "pending_replace"]);
export const LABEL = { swing: "סווינג", graham: "גראהם", momentum: "מומנטום" };
export const alp = s => String(s || "").trim().toUpperCase().replace("-", ".");
// כמו round(x, 2) ב-Python: לפי הערך הבינארי המדויק, ותיקו בדיוק באמצע הולך לזוגי
export const r2 = x => { if (Number.isInteger(x * 8) && !Number.isInteger(x * 4)) { const f = Math.floor(x * 100); return (f % 2 ? f + 1 : f) / 100; } return Number(x.toFixed(2)); };
const r1 = x => Number(x.toFixed(1)), r4 = x => Number(x.toFixed(4));
export const nyDay = now => new Date(now - 4 * 36e5).toISOString().slice(0, 10);
const cid = (deps, prefix, sym) => `${prefix}${sym}-${new Date(deps.now()).toISOString().replace(/\D/g, "").slice(0, 14)}-${[...crypto.getRandomValues(new Uint8Array(2))].map(b => b.toString(16).padStart(2, "0")).join("")}`;

// ---------- חישוב ----------
export function size(equity, entry, stop, cash = null, quality = null) {
  if (!(equity && entry > 0 && stop < entry)) return { qty: 0, risk: 0, value: 0 };
  const mult = quality !== null && quality !== undefined && quality in QRISK ? QRISK[quality] / RISK : 1;
  let qty = Math.min(Math.floor(equity * RISK * mult / (entry - stop)), Math.floor(equity * MAX_POS / entry));
  if (cash !== null && cash >= 0) qty = Math.min(qty, Math.floor(cash / entry));
  qty = Math.max(qty, 0);
  return { qty, risk: r2(qty * (entry - stop)), value: r2(qty * entry) };
}
export function planSwing(rows, equity, cash, prices, busy, open) {
  const slots = Math.max(0, SWING_MAX - open), out = []; let left = Math.max(0, cash);
  for (const r of [...rows].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999))) {
    if (out.length >= slots) break;
    const sym = alp(r.ticker), px = prices[sym];
    if (busy.has(sym) || !(px > 0) || Math.abs(px / r.close - 1) > MAX_GAP) continue;
    const stop = r2(px - r.stop_dist);
    if (!(stop > 0 && stop < px)) continue;
    const s = size(equity, px, stop, left, r.quality);
    if (s.qty < 1) continue;
    left -= s.qty * px;
    out.push({ ticker: sym, qty: s.qty, price: r2(px), stop, risk: s.risk, value: s.value, quality: r.quality ?? null, pct: equity ? r1(s.value / equity * 100) : null });
  }
  return out;
}
export const grahamCandidates = rows => rows.filter(r => r.signal_kind !== "פסילה" && r.momentum_12_1 !== null && r.momentum_12_1 > 0)
  .sort((a, b) => (a.value_rank === null) - (b.value_rank === null) || (a.value_rank || 0) - (b.value_rank || 0));
export function planGraham(rows, equity, cash, prices, busy, held) {
  const free = Math.max(0, GRAHAM_SLOTS - held), per = equity / GRAHAM_SLOTS, out = []; let left = Math.max(0, cash);
  for (const r of grahamCandidates(rows)) {
    if (out.length >= free) break;
    const sym = alp(r.ticker), px = prices[sym];
    if (busy.has(sym) || !(px > 0)) continue;
    const qty = Math.floor(Math.min(per, left) / px);
    if (qty < 1) continue;
    const limit = r2(px * 1.005); left -= qty * limit;
    out.push({ ticker: sym, qty, price: limit, target: r2(limit * (1 + TARGET)), value: r2(qty * limit), value_rank: r.value_rank, pct: equity ? r1(qty * limit / equity * 100) : null });
  }
  return out;
}
const mrow = (side, ticker, qty, value, price, r, close_all = false) => ({ side, ticker, qty, value: r2(value), price: r2(price), rank: r ? r.rank : null, ret: r ? r.ret : null, close_all });
export function fitCash(buys, cash) {
  const total = buys.reduce((s, b) => s + b.value, 0);
  if (total <= cash) return buys;
  const k = Math.max(0, cash) / total;
  return buys.map(b => ({ b, v: Math.floor(b.value * k * 100) / 100 })).filter(x => x.v >= MIN_TRADE).map(({ b, v }) => ({ ...b, value: v, qty: r4(v / b.price) }));
}
export function planMomentum(top, positions, equity, cash, prices, busy) {
  const picks = Object.fromEntries(top.map(r => [r.ticker, r])), slot = equity > 0 ? equity / TOP_N : 0, sells = [], buys = [], least = Math.max(MIN_TRADE, DRIFT * slot);
  for (const sym of Object.keys(positions).sort()) {
    if (busy.has(sym)) continue;
    const qty = positions[sym].qty, px = prices[sym] || positions[sym].price || 0;
    if (qty <= 0 || px <= 0) continue;
    const r = picks[sym];
    if (!r) sells.push(mrow("sell", sym, qty, qty * px, px, null, true));
    else if (qty * px - slot >= least) { const part = Math.floor((qty * px - slot) / px * 1e6) / 1e6; sells.push(mrow("sell", sym, part, part * px, px, r)); }
  }
  for (const r of top) {
    const sym = r.ticker, px = prices[sym];
    if (busy.has(sym) || !(px > 0)) continue;
    const need = Math.floor((slot - ((positions[sym] || {}).qty || 0) * px) * 100) / 100;
    if (need >= least) buys.push(mrow("buy", sym, r4(need / px), need, px, r));
  }
  return [...sells, ...fitCash(buys, Math.max(0, cash) + sells.reduce((s, x) => s + x.value, 0))];
}
// יום האות של המומנטום: יום המסחר האחרון של החודש הקודם
export function signalDay(today) { let d = today.slice(0, 7) + "-01"; do d = addDays(d, -1); while (!isTrading(d)); return d; }

// ---------- גופי הבקשות ----------
const swingBody = (p, id) => ({ symbol: p.ticker, qty: String(p.qty), side: "buy", type: "market", time_in_force: "gtc", order_class: "oto", stop_loss: { stop_price: p.stop.toFixed(2) }, client_order_id: id });
export const entryBody = (symbol, qty, entry, target, stop = null) => ({ symbol, qty: String(qty), side: "buy", type: "limit", limit_price: entry.toFixed(2), time_in_force: "gtc",
  order_class: stop !== null ? "bracket" : "oto", take_profit: { limit_price: target.toFixed(2) }, ...(stop !== null ? { stop_loss: { stop_price: stop.toFixed(2) } } : {}) });
const momBody = (p, id) => ({ symbol: p.ticker, side: p.side, type: "market", time_in_force: "day", client_order_id: id, ...(p.side === "buy" ? { notional: p.value.toFixed(2) } : { qty: String(p.qty) }) });

// ---------- אלפקה ----------
async function send(deps, a, method, path, body) {
  try {
    const r = await deps.fetch(base(a) + path, { method, headers: { "APCA-API-KEY-ID": a.key, "APCA-API-SECRET-KEY": a.secret, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, data: j || {} } : { ok: false, error: `אלפקה השיבה ${r.status}: ${String(j.message || "").slice(0, 200)}` };
  } catch { return { ok: false, error: "אין תשובה מאלפקה. בדוק ברשימת ההוראות אם זה נשלח." }; }
}
export async function prices(deps, a, syms) {
  if (!syms.length) return {};
  const q = await alpacaData(deps, a, `/v2/stocks/trades/latest?symbols=${encodeURIComponent([...new Set(syms.map(alp))].join(","))}`);
  return Object.fromEntries(Object.entries(q.trades || {}).filter(([, t]) => t && Number(t.p) > 0).map(([s, t]) => [s, Number(t.p)]));
}
const openOrders = (deps, a, nested = "") => alpacaGet(deps, a, `/v2/orders?status=open&limit=500${nested}`);
async function book(deps, a) {
  const [acct, pos, orders] = await Promise.all([alpacaGet(deps, a, "/v2/account"), alpacaGet(deps, a, "/v2/positions"), openOrders(deps, a)]);
  if (acct.status === "ACCOUNT_CLOSED") throw new Error("החשבון סגור באלפקה");
  const held = new Set(pos.map(p => p.symbol)), pending = new Set(orders.filter(o => o.side === "buy").map(o => o.symbol));
  return { equity: num(acct.equity) || 0, rawCash: num(acct.cash) || 0, cash: Math.min(num(acct.cash) || 0, num(acct.buying_power) || 0), pos, orders, held,
    busy: new Set([...held, ...orders.map(o => o.symbol)]), count: new Set([...held, ...pending]).size };
}
const swingMap = async (deps, a) => swingEntries(flatten(await alpacaGet(deps, a, "/v2/orders?status=closed&limit=500&direction=desc&nested=true")));
const swingCount = (b, map) => [...b.held].filter(s => map[s]).length + b.orders.filter(o => o.side === "buy" && String(o.client_order_id || "").startsWith("swing-")).length;
const market = async (deps, a) => (await alpacaGet(deps, a, "/v2/clock")).is_open === true;
const none = reason => ({ plan: [], reason });
export const swingHeld = swingMap;
export const watch = async deps => { const r = await deps.fetch(REPO_RAW + "tech_results.csv", { cf: { cacheTtl: 300 }, signal: AbortSignal.timeout(15000) }); return r.ok ? watchRows(await r.text()) : []; };

export const getState = async (deps, k) => ((await deps.db.prepare("SELECT value FROM state WHERE key = ?").bind(k).first()) || {}).value;
export const putState = (deps, k, v) => deps.db.prepare("INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
// ---------- תוכניות ----------
async function swingPlan(deps, a) {
  const scan = await swingScan(deps);
  if (!scan || scan.day !== lastClosed(deps.now(), 4)) return none("אין סריקה מיום המסחר האחרון");
  if (scan.market_ok === false) return none("SPY מתחת לממוצע 200: לפי הכלל אין כניסות חדשות");
  if (!scan.rows.length) return none("אין אותות היום");
  const [b, map, px] = await Promise.all([book(deps, a), swingMap(deps, a), prices(deps, a, scan.rows.map(r => r.ticker))]);
  const plan = planSwing(scan.rows, b.equity, b.cash, px, b.busy, swingCount(b, map));
  return { plan, live: a.live, equity: b.equity, cash: b.cash, reason: plan.length ? null : "אין מקום פנוי או מזומן" };
}
async function grahamPlan(deps, a) {
  const rows = await watch(deps);
  if (!rows.length) return none("רשימת המועמדות לא נטענה");
  const cand = grahamCandidates(rows);
  const [b, px] = await Promise.all([book(deps, a), prices(deps, a, cand.map(r => r.ticker))]);
  const plan = planGraham(rows, b.equity, b.cash, px, b.busy, b.count);
  return { plan, equity: b.equity, cash: b.cash, reason: plan.length ? null : "התיק מלא (15) או שאין מזומן" };
}
async function momentumPlan(deps, a) {
  const today = nyDay(deps.now()), scan = await swingScan(deps), m = (scan && scan.momentum) || {};
  if (await getState(deps, "momentum_done") === today.slice(0, 7)) return none("האיזון של החודש כבר בוצע; הבא ביום המסחר הראשון של החודש הבא");
  if (m.asof !== signalDay(today) || (m.rows || []).length < TOP_N) return none(m.error || "הדירוג של החודש עוד לא חושב ב-GitHub");
  const b = await book(deps, a), positions = Object.fromEntries(b.pos.map(p => [p.symbol, { qty: num(p.qty) || 0, price: num(p.current_price) }]));
  const px = await prices(deps, a, [...m.rows.map(r => r.ticker), ...Object.keys(positions)]), missing = m.rows.filter(r => !px[r.ticker]).map(r => r.ticker);
  if (missing.length) return none("אין מחיר עדכני ל-" + missing.join(", "));
  const plan = planMomentum(m.rows, positions, b.equity, b.rawCash, px, new Set(b.orders.map(o => o.symbol)));
  return { plan, equity: b.equity, cash: b.rawCash, asof: m.asof, ref: m.ref, reason: plan.length ? null : "התיק כבר מאוזן" };
}
export async function planFor(deps, kind) {
  const a = accounts(deps.cfg).find(x => x.id === kind);
  if (!a || !LABEL[kind]) return none("החשבון לא מוגדר ב-Cloudflare");
  try { return await (kind === "swing" ? swingPlan : kind === "graham" ? grahamPlan : momentumPlan)(deps, a); }
  catch (e) { return { ...none(`לא הצלחתי לקרוא את החשבון (${e.message})`), failed: true }; }
}
const result = (p, r) => ({ ticker: p.ticker, side: p.side || "buy", qty: p.qty, ok: r.ok, status: r.ok ? r.data.status : null, error: r.ok ? null : r.error, id: r.ok ? r.data.id : null });
async function sendMomentum(deps, a, p) {
  const id = cid(deps, "mom-", p.ticker); let r = await send(deps, a, "POST", "/v2/orders", momBody(p, id));
  if (!r.ok && /fraction/i.test(r.error)) {              // מניה שאלפקה לא מוכרת בה שברים
    const n = p.side === "buy" ? Math.floor(p.value / p.price) : Math.floor(p.qty);
    if (n >= 1) r = await send(deps, a, "POST", "/v2/orders", { symbol: p.ticker, side: p.side, type: "market", time_in_force: "day", qty: String(n), client_order_id: id + "w" });
  }
  return result(p, r);
}
// שולח רק סימולים שאושרו, אחרי חישוב מחדש
const SWITCHED = "החשבון הוחלף בין נייר לכסף אמיתי מאז שההצעה הוכנה. לא נשלח כלום. בקש תוכנית חדשה.";
// נעילה: שני אישורים בו זמנית (מסך וטלגרם) לא יקנו פעמיים באותו מזומן
async function locked(deps, fn) {
  const now = String(deps.now()), r = await deps.db.prepare("INSERT INTO state (key, value) VALUES ('live_lock', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE CAST(state.value AS INTEGER) < ?").bind(now, deps.now() - 12e4).run();
  if (!r.meta.changes) return { rows: [], note: "קנייה אחרת בחשבון האמיתי עוד בתהליך. לא נשלח כלום. נסה שוב בעוד דקה." };
  try { return await fn(); } finally { await deps.db.prepare("DELETE FROM state WHERE key = 'live_lock' AND value = ?").bind(now).run(); }
}
// live: מה שהמשתמש ראה כשאישר. אם החשבון הוחלף מאז, לא שולחים
export async function execute(deps, kind, want, live = false) {
  const a = accounts(deps.cfg).find(x => x.id === kind);
  if (a && a.live !== !!live) return { rows: [], note: SWITCHED };
  if (!a || !a.live) return executeNow(deps, kind, want);
  return locked(deps, () => executeNow(deps, kind, want));
}
async function executeNow(deps, kind, want) {
  const a = accounts(deps.cfg).find(x => x.id === kind), ok = new Set((want || []).map(alp)), out = [];
  if (!a || !LABEL[kind] || !ok.size) return { rows: [] };
  if (kind === "momentum" && !await market(deps, a).catch(() => false)) return { rows: [], note: "השוק סגור: איזון מאשרים כשהשוק פתוח. לא נשלח כלום." };
  const res = await planFor(deps, kind), plan = res.plan.filter(p => ok.has(p.ticker));
  if (!plan.length) return { rows: [], note: res.reason };
  if (kind !== "momentum") {
    for (const p of plan) out.push(result(p, await send(deps, a, "POST", "/v2/orders", kind === "swing" ? swingBody(p, cid(deps, "swing-", p.ticker)) : entryBody(p.ticker, p.qty, p.price, p.target))));
    return { rows: out };
  }
  const buys = plan.filter(p => p.side === "buy");
  for (const p of plan) if (p.side === "sell") out.push(await sendMomentum(deps, a, p));
  // הקניות מחכות לביצוע המכירות. הן נשלחות ב-jobTick, שרץ כל דקה
  if (buys.length) await deps.db.prepare("INSERT INTO jobs (body, at) VALUES (?, ?)").bind(JSON.stringify({ buys, sells: out.filter(r => r.ok).map(r => r.id), clean: out.every(r => r.ok) }), deps.now()).run();
  else if (out.every(r => r.ok)) await putState(deps, "momentum_done", nyDay(deps.now()).slice(0, 7));
  return { rows: out, note: buys.length ? `${buys.length} קניות יישלחו אחרי שהמכירות יתבצעו, בתוך דקה או שתיים.` : null };
}
export async function jobTick(deps) {
  const j = await deps.db.prepare("SELECT id, body, at FROM jobs ORDER BY id LIMIT 1").bind().first();
  if (!j) return null;
  const a = accounts(deps.cfg).find(x => x.id === "momentum"), job = JSON.parse(j.body), late = deps.now() - j.at > 10 * 6e4;
  const waiting = a && job.sells.length ? (await openOrders(deps, a)).some(o => job.sells.includes(o.id)) : false;
  if (waiting && !late) return null;
  const cash = a && !waiting ? num((await alpacaGet(deps, a, "/v2/account")).cash) || 0 : 0;
  // נמחק לפני השליחה: עדיף קנייה שלא נשלחה על קנייה שנשלחה פעמיים
  if (!(await deps.db.prepare("DELETE FROM jobs WHERE id = ?").bind(j.id).run()).meta.changes) return null;
  if (!a || waiting || late) return { rows: [], note: `המכירות לא הושלמו בתוך 10 דקות, ולכן ${job.buys.length} הקניות לא נשלחו. שלח /momentum כדי לנסות שוב.` };
  const out = []; for (const p of fitCash(job.buys, cash)) out.push(await sendMomentum(deps, a, p));
  if (job.clean && out.length && out.every(r => r.ok)) await putState(deps, "momentum_done", nyDay(deps.now()).slice(0, 7));
  return { rows: out };
}

// ---------- פעולות בודדות ----------
// ביטול ההוראות הפתוחות של הסימולים, והמתנה עד שהכמות משתחררת
async function cancelAll(deps, a, orders) {
  const ids = orders.map(o => o.id).filter(Boolean);
  for (const id of ids) { const r = await send(deps, a, "DELETE", `/v2/orders/${id}`); if (!r.ok) return { error: `ביטול פקודה נכשל. ${r.error}` }; }
  for (let i = 0; i < 10 && ids.length; i++) {
    const left = await openOrders(deps, a).catch(() => null);
    if (left && !flatten(left).some(o => ids.includes(o.id))) return { n: ids.length };
    await deps.sleep(1000);
  }
  return { n: ids.length };
}
export async function closeSwing(deps, syms, { any = false, kind = "swing" } = {}) {
  const a = accounts(deps.cfg).find(x => x.id === kind), out = [];
  if (!a) return [{ ticker: "-", ok: false, error: "החשבון לא מוגדר" }];
  const [map, orders] = await Promise.all([any ? {} : swingMap(deps, a), openOrders(deps, a, "&nested=true")]), flat = flatten(orders);
  for (const sym of [...new Set(syms.map(alp))]) {
    if (!any && !map[sym]) { out.push({ ticker: sym, ok: false, error: "אינה פוזיציית סווינג" }); continue; }
    const c = await cancelAll(deps, a, flat.filter(o => o.symbol === sym && OPEN.has(o.status)));
    if (c.error) { out.push({ ticker: sym, ok: false, error: `${c.error} לא נמכר.` }); continue; }
    const r = await send(deps, a, "DELETE", `/v2/positions/${encodeURIComponent(sym)}`);
    out.push(r.ok ? { ticker: sym, ok: true, status: r.data.status } : { ticker: sym, ok: false, error: `${c.n ? "הסטופ בוטל אבל המכירה נדחתה, והפוזיציה כרגע בלי סטופ. " : ""}${r.error}` });
  }
  return out;
}
const bad = (status, error) => ({ status, body: { error } });
const okId = s => /^[0-9a-fA-F-]{36}$/.test(s);
async function cancel(deps, a, b) {
  if (b.confirm !== "CANCEL") return bad(400, "חסר אישור");
  const id = String(b.id || ""); if (!okId(id)) return bad(400, "מזהה פקודה לא תקין");
  const o = await alpacaGet(deps, a, `/v2/orders/${id}`);
  if (a.live && !isSwing(o)) return bad(400, "זו לא הוראה של הסווינג, ולכן לא מבטלים אותה מכאן");
  if (!OPEN.has(o.status)) return bad(409, `הפקודה כבר במצב ${o.status} ואי אפשר לבטל אותה`);
  const r = await send(deps, a, "DELETE", `/v2/orders/${id}`);
  return r.ok ? { status: 200, body: { ok: true, ticker: o.symbol } } : bad(502, r.error);
}
async function renew(deps, a, b) {
  if (b.confirm !== "RENEW") return bad(400, "חסר אישור");
  if (a.id !== "graham") return bad(400, "חידוש יעד +50% שייך רק לחשבון גראהם");
  const sym = alp(b.ticker); if (!/^[A-Z.]{1,10}$/.test(sym)) return bad(400, "סימול לא תקין");
  if ((await swingMap(deps, a))[sym]) return bad(400, "זו פוזיציית סווינג: היציאה שלה לפי זמן, לא ביעד +50%");
  const p = await alpacaGet(deps, a, `/v2/positions/${sym}`), qty = Math.floor(Number(p.qty) + 1e-9), avg = num(p.avg_entry_price), cur = num(p.current_price);
  if (!(avg > 0)) return bad(502, "לא הצלחתי לקרוא כמות ומחיר כניסה");
  if (!(qty >= 1)) return bad(400, "בפוזיציה יש רק שבר מניה, ואלפקה לא מקבלת עליו פקודה שנשארת פתוחה. מכירה תהיה ידנית.");
  const target = r2(avg * (1 + TARGET));
  if (cur && target <= cur) return bad(400, "המחיר כבר מעל היעד. לפי כלל גראהם זה זמן למכור, לא לחדש");
  let stop = null;
  if (b.use_stop) {
    const atr = ((await watch(deps)).find(w => alp(w.ticker) === sym) || {}).atr_pct;
    stop = Math.max(r2(avg - avg * (atr > 0 ? atr / 100 * 2 : 0.15)), 0.01);
    if (cur && stop >= cur) return bad(400, "הסטופ לא מתחת למחיר הנוכחי");
  }
  const c = await cancelAll(deps, a, flatten(await openOrders(deps, a, "&nested=true")).filter(o => o.symbol === sym && o.side === "sell" && OPEN.has(o.status)));
  if (c.error) return bad(502, `${c.error} לא נשלחה פקודה חדשה.`);
  const r = await send(deps, a, "POST", "/v2/orders", { symbol: sym, qty: String(qty), side: "sell", type: "limit", time_in_force: "gtc",
    ...(stop === null ? { limit_price: target.toFixed(2) } : { order_class: "oco", take_profit: { limit_price: target.toFixed(2) }, stop_loss: { stop_price: stop.toFixed(2) } }) });
  return r.ok ? { status: 200, body: { ok: true, ticker: sym, target, stop, expires_at: r.data.expires_at || null, cancelled: c.n } }
    : bad(502, `${c.n ? "הפקודות הישנות בוטלו אבל החדשה נדחתה, והפוזיציה כרגע בלי פקודת יציאה. נסה שוב בעוד רגע. " : ""}${r.error}`);
}
async function buyGraham(deps, a, b) {
  if (b.confirm !== "BUY") return bad(400, "חסר אישור");
  if (a.id !== "graham") return bad(400, "קנייה מרשימת המעקב שייכת רק לחשבון גראהם");
  const sym = alp(b.ticker), entry = r2(Number(b.entry)), qty = Number(b.qty);
  if (!/^[A-Z.]{1,10}$/.test(sym) || !(entry > 0) || !Number.isInteger(qty) || qty < 1) return bad(400, "סימול, מחיר או כמות לא תקינים");
  const [m, bk] = await Promise.all([prices(deps, a, [sym]), book(deps, a)]);
  if (!m[sym]) return bad(502, "אין מחיר עדכני, ולכן לא נשלחה קנייה");
  if (entry > m[sym] * (1 + ABOVE_MARKET)) return bad(400, `מחיר הכניסה ${entry.toFixed(2)} גבוה ביותר מ-3% מהמחיר בשוק (${m[sym].toFixed(2)})`);
  if (bk.busy.has(sym)) return bad(400, `כבר יש פוזיציה או פקודה פתוחה ב-${sym}`);
  if (qty * entry > bk.cash) return bad(400, "אין מספיק מזומן");
  const r = await send(deps, a, "POST", "/v2/orders", entryBody(sym, qty, entry, r2(entry * (1 + TARGET))));
  return r.ok ? { status: 200, body: { ok: true, ticker: sym, qty, status: r.data.status } } : bad(502, r.error);
}
// כל הפעולות מהמסך. המכשיר והמקור כבר נבדקו ב-handle
export async function tradeApi(deps, req, q) {
  let b; try { b = JSON.parse(req.body); } catch { b = null; }
  if (!b || typeof b !== "object") return bad(400, "בקשה לא תקינה");
  const a = accounts(deps.cfg).find(x => x.id === q.get("acct")), op = req.path.slice(11);
  if (!a) return bad(404, "החשבון לא נמצא");
  try {
    if (op === "cancel") return await cancel(deps, a, b);
    if (op === "renew") return await renew(deps, a, b);
    if (op === "buy") return await buyGraham(deps, a, b);
    if (op === "plan") {
      if (b.confirm !== "BUY" || !Array.isArray(b.tickers) || !LABEL[a.id]) return bad(400, "חסר אישור");
      return { status: 200, body: await execute(deps, a.id, b.tickers.slice(0, 60), b.live === true) };
    }
    if (op === "sell") {
      if (b.confirm !== "SELL" || a.id !== "swing") return bad(400, "חסר אישור");
      if (a.live !== (b.live === true)) return bad(409, SWITCHED);
      const [r] = await closeSwing(deps, [b.ticker]); return r.ok ? { status: 200, body: r } : bad(502, r.error);
    }
  } catch (e) { return bad(502, e.message); }
  return bad(404, "לא נמצא");
}
// קנייה אחת לפי כללי הגודל, אחרי שדרוג דירוג
export async function ratingBuy(deps, kind, sym) {
  const a = accounts(deps.cfg).find(x => x.id === kind);
  if (kind === "momentum") {
    const b = await book(deps, a), px = (await prices(deps, a, [sym]))[sym];
    if (b.busy.has(sym)) return none("כבר מוחזקת או שיש פקודה פתוחה");
    if (!px) return none("אין מחיר עדכני");
    if (b.count >= TOP_N) return none(`התיק מלא (${TOP_N})`);
    const value = Math.floor(Math.min(b.equity / TOP_N, b.cash) * 100) / 100;
    return value < MIN_TRADE ? none("אין מזומן") : { plan: [{ side: "buy", ticker: sym, value, price: r2(px), qty: r4(value / px) }] };
  }
  const scan = kind === "swing" ? await swingScan(deps) : null, rows = (kind === "swing" ? (scan && scan.day === lastClosed(deps.now(), 4) && scan.market_ok !== false ? scan.rows : []) : grahamCandidates(await watch(deps))).filter(r => alp(r.ticker) === sym);
  if (!rows.length) return none(kind === "swing" ? "אין לה אות סווינג היום" : "לא עוברת את כלל הקנייה");
  const [b, px, map] = await Promise.all([book(deps, a), prices(deps, a, [sym]), kind === "swing" ? swingMap(deps, a) : {}]);
  if (b.busy.has(sym)) return none("כבר מוחזקת או שיש פקודה פתוחה");
  const plan = kind === "swing" ? planSwing(rows, b.equity, b.cash, px, b.busy, swingCount(b, map)) : planGraham(rows, b.equity, b.cash, px, b.busy, b.count);
  return plan.length ? { plan } : none("אין מקום פנוי, מזומן או מחיר");
}
export async function executeRating(deps, o) {
  const a = accounts(deps.cfg).find(x => x.id === o.acct), head = `${LABEL[o.acct]} - ${o.sym}: `;
  if (!a || !await market(deps, a).catch(() => false)) return head + "השוק סגור, לא נשלח כלום. שלח /ratings כשהוא פתוח.";
  if (a.live !== !!o.live) return head + SWITCHED;
  if (o.side === "sell") { const [r] = await closeSwing(deps, [o.sym], { any: !a.live, kind: o.acct }); return head + (r.ok ? `נשלחה מכירה (${r.status})` : `❌ ${r.error}`); }
  if (a.live) { const r = await locked(deps, () => ratingSend(deps, a, o, head)); return typeof r === "string" ? r : head + r.note; }
  return ratingSend(deps, a, o, head);
}
async function ratingSend(deps, a, o, head) {
  const { plan, reason } = await ratingBuy(deps, o.acct, o.sym), p = plan[0];
  if (!p) return head + `לא נקנה: ${reason}`;
  const r = o.acct === "momentum" ? await sendMomentum(deps, a, p) : result(p, await send(deps, a, "POST", "/v2/orders", o.acct === "swing" ? swingBody(p, cid(deps, "swing-", o.sym)) : entryBody(o.sym, p.qty, p.price, p.target)));
  return head + (r.ok ? `נשלחה קנייה, ${p.qty} מניות (${r.status})` : `❌ ${r.error}`);
}
