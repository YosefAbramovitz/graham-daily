// טלגרם כשהמסחר בענן: הצעות עם כפתורי אישור, והודעת הבוקר. אותו נוסח וסדר כמו ב-app.py (tg_offer, remind_tick, ratings_check).
import { accounts, alpacaGet, lastClosed, num, ratingsFile, swingScan, view } from "./core.js";
import { LABEL, alp, closeSwing, execute, executeRating, getState, jobTick, nyDay, planFor, putState, ratingBuy, swingHeld, watch } from "./trade.js";

const TTL = 6 * 36e5, TRIES = 5;
export async function tg(deps, method, payload) {
  try {
    const r = await deps.fetch(`https://api.telegram.org/bot${deps.cfg.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
    const j = await r.json();
    return j.ok ? j.result : null;
  } catch { return null; }
}
export const say = (deps, text, extra) => tg(deps, "sendMessage", { chat_id: deps.cfg.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true, ...extra });
export const ltr = t => `\u2066${t}\u2069`;
export const mainCloud = async deps => await getState(deps, "main") === "cloud";      // הכתובת הראשית מגיעה לענן
export const cloudTrades = async deps => await getState(deps, "trade") === "cloud";
const usd = v => "$" + Math.round(v).toLocaleString("en-US");

// ---------- הצעות ----------
const hexId = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, "0")).join("");
function line(kind, p, on) {
  const box = on ? "✅" : "⬜";
  if (kind === "momentum") return `${box} ${p.side === "sell" ? "מכירה" : "קנייה"} ${p.ticker} ${usd(p.value)} (${p.close_all ? "יצאה מה-20" : `#${p.rank}, 3 ח' ${ltr((p.ret >= 0 ? "+" : "") + (p.ret * 100).toFixed(0) + "%")}`})`;
  return `${box} ${p.ticker}: ${p.qty} × ${p.price} = ${usd(p.value)} (${kind === "swing" ? `סטופ ${p.stop}` : `לימיט ${p.price}, יעד ${p.target}`})`;
}
export function offerText(o) {
  if (o.type === "sell") return [`${o.live ? "💵 כסף אמיתי\n" : ""}סווינג - יום היציאה: למכור לפי הכלל (מרקט, הסטופ מבוטל קודם)`, ...o.items.map(s => `${o.sel.includes(s) ? "✅" : "⬜"} ${s}`)].join("\n");
  if (o.type === "rating") return o.text;
  const on = o.plan.filter(p => o.sel.includes(p.ticker)), sum = side => usd(on.filter(p => (p.side || "buy") === side).reduce((s, p) => s + p.value, 0));
  return [`${LABEL[o.kind]} - ${o.kind === "momentum" ? "איזון חודשי" : "קניות"} לאישור (${o.live ? "💵 כסף אמיתי" : "חשבון נייר"}), מזומן ${usd(o.cash)}`,
    ...(o.asof ? [`דירוג: תשואה מ-${o.ref} עד ${o.asof}`] : []), "", ...o.plan.map(p => line(o.kind, p, o.sel.includes(p.ticker))), "",
    (o.kind === "momentum" ? `מכירות ${sum("sell")} · ` : "") + `קניות ${sum("buy")} (${on.length} פקודות)`,
    "לחיצה על מניה מורידה או מחזירה אותה. המחירים יחושבו מחדש ברגע האישור." + (o.kind === "momentum" ? " לאשר כשהשוק פתוח: קודם מוכר, אחר כך קונה." : "")].join("\n");
}
function keyboard(tok, o) {
  if (o.type === "rating") return { inline_keyboard: [[{ text: `אשר ${o.side === "sell" ? "מכירה" : "קנייה"} של ${o.sym}`, callback_data: `ok|${tok}` }, { text: "לא", callback_data: `no|${tok}` }]] };
  const items = o.type === "sell" ? o.items : o.plan.map(p => p.ticker), rows = [];
  items.forEach((s, i) => { if (i % 3 === 0) rows.push([]); rows[rows.length - 1].push({ text: `${o.sel.includes(s) ? "✅" : "⬜"} ${s}`, callback_data: `t|${tok}|${s}` }); });
  rows.push([{ text: `${o.type === "sell" ? "מכור" : "אשר"} (${o.sel.length})`, callback_data: `ok|${tok}` }, { text: o.type === "sell" ? "לא עכשיו" : "בטל", callback_data: `no|${tok}` }]);
  return { inline_keyboard: rows };
}
async function offer(deps, o) {
  const tok = hexId(), db = deps.db;
  await db.prepare("DELETE FROM offers WHERE at < ?").bind(deps.now() - TTL).run();
  await db.prepare("INSERT INTO offers (tok, body, at) VALUES (?, ?, ?)").bind(tok, JSON.stringify(o), deps.now()).run();
  if (await say(deps, offerText(o).slice(0, 4000), { reply_markup: keyboard(tok, o) })) return true;
  await db.prepare("DELETE FROM offers WHERE tok = ?").bind(tok).run();
  return false;
}
// {sent, reason, failed}
export async function offerPlan(deps, kind, quiet) {
  const r = await planFor(deps, kind);
  if (!r.plan.length) { if (!quiet) await say(deps, `${LABEL[kind]}: אין מה לשלוח. ${r.reason || ""}`); return { sent: false, reason: r.reason, failed: r.failed }; }
  const sent = await offer(deps, { type: "buy", kind, plan: r.plan, sel: r.plan.map(p => p.ticker), cash: r.cash, asof: r.asof, ref: r.ref, live: r.live });
  return { sent, failed: !sent, reason: sent ? null : "ההודעה לא נשלחה" };
}
export function resultText(kind, r) {
  const lines = r.rows.map(x => `${x.ok ? "✅" : "❌"} ${kind === "momentum" ? (x.side === "sell" ? "מכירה " : "קנייה ") : ""}${x.ticker} ${x.qty}${x.ok ? ` (${x.status})` : ` - ${x.error}`}`);
  return [`${LABEL[kind]}: ${r.rows.length ? "נשלח" : "לא נשלחה אף פקודה."}`, ...lines, ...(r.note ? [r.note] : [])].join("\n");
}
const sellOffer = async (deps, o) => {
  const a = accounts(deps.cfg).find(x => x.id === "swing");
  return a && a.live !== !!o.live ? [{ ticker: "-", ok: false, error: "החשבון הוחלף בין נייר לכסף אמיתי. לא נשלח כלום." }] : closeSwing(deps, o.sel);
};
async function run(deps, o) {
  if (o.type === "rating") return executeRating(deps, o);
  if (!o.sel.length) return "לא נבחרה אף מניה, לא נשלח כלום.";
  if (o.type === "sell") return ["סווינג - מכירה:", ...(await sellOffer(deps, o)).map(r => `${r.ok ? "✅" : "❌"} ${r.ticker}${r.ok ? ` (${r.status})` : ` - ${r.error}`}`)].join("\n");
  return resultText(o.kind, await execute(deps, o.kind, o.sel, o.live));
}
export async function click(deps, cq) {
  const [act, tok, sym] = String(cq.data || "").split("|"), chat_id = deps.cfg.TELEGRAM_CHAT_ID, message_id = cq.message && cq.message.message_id;
  const answer = (text, show_alert) => tg(deps, "answerCallbackQuery", { callback_query_id: cq.id, text, show_alert });
  const edit = (text, reply_markup) => tg(deps, "editMessageText", { chat_id, message_id, text: text.slice(0, 4000), reply_markup });
  const row = await deps.db.prepare("SELECT body FROM offers WHERE tok = ? AND at >= ?").bind(tok || "", deps.now() - TTL).first();
  const expired = () => answer("פג תוקף או כבר טופל. שלח /plan או /ratings", true);
  if (!row) return expired();
  const o = JSON.parse(row.body);
  if (act === "t") {
    const all = o.type === "sell" ? o.items : (o.plan || []).map(p => p.ticker);
    if (!all.includes(sym)) return expired();
    o.sel = o.sel.includes(sym) ? o.sel.filter(s => s !== sym) : [...o.sel, sym];
    await deps.db.prepare("UPDATE offers SET body = ? WHERE tok = ?").bind(JSON.stringify(o), tok).run();
    await answer(); return edit(offerText(o), keyboard(tok, o));
  }
  if (act !== "ok" && act !== "no") return expired();
  // המחיקה היא המנעול: לחיצה כפולה מוצאת אפס שורות ולא שולחת פעמיים
  if (!(await deps.db.prepare("DELETE FROM offers WHERE tok = ?").bind(tok).run()).meta.changes) return expired();
  if (act === "no") { await answer("בוטל"); return edit("בוטל, לא נשלחו פקודות."); }
  await answer("שולח...");
  await edit("שולח... אם לא תופיע כאן תוצאה, בדוק ברשימת ההוראות במסך.");
  let text; try { text = await run(deps, o); } catch (e) { text = `שגיאה בשליחה: ${e.message}\nבדוק במסך מה נשלח.`; }
  return await edit(text) || say(deps, text.slice(0, 4000));
}

// ---------- דירוגי אנליסטים ----------
// זהה ל-describe ב-ratings.py
export const describe = ev => [...ev].sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : 0).map(e => {
  const grade = e.from && e.from !== e.to ? `${e.from} → ${e.to}` : e.to;
  return `• ${e.kind === "down" ? "הורדה" : e.action === "init" ? "תחילת סיקור" : "העלאה"}: ${e.firm}: ${ltr(grade)}${e.target ? `, יעד $${Math.round(e.target).toLocaleString("en-US")}` : ""} (${e.day})`;
}).join("\n");
export const fresh = (f, now) => f && f.events && now - Date.parse(f.at) < 4 * 864e5;
// {f, items: [{side, acct, sym, ev, pos}], problems}
export async function ratingItems(deps) {
  const accts = accounts(deps.cfg).filter(a => LABEL[a.id]);
  const [f, scan, rows, ...pos] = await Promise.all([ratingsFile(deps), swingScan(deps), watch(deps).catch(() => []), ...accts.map(a => alpacaGet(deps, a, "/v2/positions").catch(() => null))]);
  if (!fresh(f, deps.now())) throw new Error("אין בדיקה עדכנית ב-GitHub");
  const cand = { swing: scan && scan.day === lastClosed(deps.now(), 4) ? scan.rows.map(r => r.ticker) : [], graham: rows.filter(r => r.signal_kind !== "פסילה").map(r => r.ticker), momentum: (scan && scan.momentum && scan.momentum.tickers) || [] };
  const items = [], problems = [];
  // בחשבון אמיתי מתייחסים רק למה שהסווינג קנה
  await Promise.all(accts.map(async (a, i) => { if (a.live && pos[i]) pos[i] = await swingHeld(deps, a).then(m => pos[i].filter(p => m[p.symbol]), () => null); }));
  accts.forEach((a, i) => {
    if (!Array.isArray(pos[i])) { problems.push(`${a.label}: לא הצלחתי לקרוא את הפוזיציות.`); return; }
    const held = new Map(pos[i].map(p => [alp(p.symbol), p]));
    for (const s of [...held.keys()].sort()) if ((f.events[s] || []).some(e => e.kind === "down")) items.push({ side: "sell", live: a.live, acct: a.id, sym: s, ev: f.events[s], pos: held.get(s) });
    for (const s of [...new Set(cand[a.id].map(alp))].sort()) if (!held.has(s) && (f.events[s] || []).length && f.events[s].every(e => e.kind === "up")) items.push({ side: "buy", live: a.live, acct: a.id, sym: s, ev: f.events[s] });
  });
  return { f, items, problems };
}
const evKey = i => `rate:${i.acct}:${i.sym}:${i.side}:${i.ev.map(e => e.day + e.firm).sort().pop()}`.slice(0, 200);
// resend: גם מה שכבר הוצע (‎/ratings). מחזיר {text, more}. עד BATCH בכל פעם, בגלל מגבלת 50 בקשות להפעלה
const BATCH = 6;
export async function offerRatings(deps, resend) {
  const { f, items, problems } = await ratingItems(deps), notes = [...problems]; let sent = 0, seen = 0, more = 0;
  const today = nyDay(deps.now());
  for (const i of items) {
    if (!resend && await getState(deps, evKey(i))) continue;
    if (++seen > BATCH) { more++; continue; }
    const head = `${i.live ? "💵 כסף אמיתי\n" : ""}${LABEL[i.acct]} · בקשת ${i.side === "sell" ? "מכירה" : "קנייה"}: ${i.sym}\n${describe(i.ev)}\n`; let text;
    if (i.side === "sell") text = head + `מוחזק: ${i.pos.qty} מניות, ${ltr(((num(i.pos.unrealized_plpc) || 0) * 100).toFixed(1) + "%")}\nאישור = ביטול פקודות היציאה ומכירה של הכל במחיר השוק.`;
    else {
      const { plan, reason } = await ratingBuy(deps, i.acct, i.sym).catch(e => ({ plan: [], reason: e.message })), p = plan[0];
      if (!p) { notes.push(`${i.sym} (${LABEL[i.acct]}): שודרגה, בלי הצעת קנייה - ${reason}`); await putState(deps, evKey(i), today); continue; }
      text = head + `${p.qty} × ${p.price} = ${usd(p.value)} (${i.acct === "swing" ? `market עם סטופ ${p.stop}` : i.acct === "graham" ? `limit ${p.price}, יעד ${p.target}` : "market ליום, בלי סטופ"})`;
    }
    if (await offer(deps, { type: "rating", side: i.side, live: i.live, acct: i.acct, sym: i.sym, text })) { sent++; await putState(deps, evKey(i), today); }
  }
  if (more && resend) notes.push(`ועוד ${more} שינויים שלא הוצגו.`);
  return { more, text: [`דירוגי אנליסטים (Yahoo Finance): נבדקו ${f.checked - (f.empty || 0)} מניות, ${sent} בקשות לאישור.`, ...notes].join("\n").slice(0, 4000) };
}

// ---------- הודעת הבוקר: שלב אחד בכל דקה, בגלל מגבלת העיבוד לכל הפעלה ----------
const STAGES = {
  async sell(deps) {
    const a = accounts(deps.cfg).find(x => x.id === "swing"); if (!a) return null;
    const v = await view(deps, [a], "swing"); if (!v.history_ok) throw new Error("הפקודות לא נטענו");
    const due = v.rows.filter(r => r.swing && r.deadline_days <= 0).map(r => r.ticker).sort();
    if (!due.length) return null;
    if (!await offer(deps, { type: "sell", live: a.live, items: due, sel: due })) throw new Error("ההודעה לא נשלחה");
    return `סווינג - יום היציאה: ${due.join(", ")} (כפתור מכירה בהודעה נפרדת)`;
  },
  swing: deps => morningPlan(deps, "swing"), graham: deps => morningPlan(deps, "graham"),
  async momentum(deps) {
    const a = accounts(deps.cfg).find(x => x.id === "momentum"), today = nyDay(deps.now()), month = today.slice(0, 7);
    if (!a || await getState(deps, "momentum_done") === month || await getState(deps, "momentum_offered") === month) return null;
    if (!(await alpacaGet(deps, a, "/v2/positions")).length && Number(today.slice(8)) > 7) return null;
    const note = await morningPlan(deps, "momentum");
    if (note.includes("לאישור")) await putState(deps, "momentum_offered", month);
    return note;
  },
  ratings: deps => offerRatings(deps, false).catch(e => ({ text: `דירוגי אנליסטים: ${e.message}` })),
};
async function morningPlan(deps, kind) {
  const r = await offerPlan(deps, kind, true);
  if (r.failed) throw new Error(r.reason);
  return r.sent ? `${LABEL[kind]}: פקודות לאישור בהודעה נפרדת.` : `${LABEL[kind]}: אין פקודות לאישור. ${r.reason || ""}`;
}
export async function morningTick(deps) {
  const today = nyDay(deps.now()), names = Object.keys(STAGES);
  let s = JSON.parse(await getState(deps, "morning") || "{}");
  if (s.day === today && s.done) return "sent before";
  if (s.day !== today) {
    const a = accounts(deps.cfg)[0]; if (!a) return "no account";
    const c = await alpacaGet(deps, a, "/v2/clock");
    if (!c.is_open || String(c.timestamp).slice(0, 10) !== today) return "closed";
    s = { day: today, stage: 0, tries: 0, notes: [] };
  }
  const name = names[s.stage];
  if (name) {
    s.tries++; await putState(deps, "morning", JSON.stringify(s));       // נשמר לפני העבודה, כדי שהפעלה שנקטעה לא תחזור בלי סוף
    if (s.tries > TRIES) { s.notes.push(`${LABEL[name] || (name === "sell" ? "מכירות סווינג" : "דירוגים")}: ההכנה נכשלה היום. אפשר לנסות ידנית מהבוט או מהמסך.`); }
    else { const r = await STAGES[name](deps), note = r && r.text || r;
      if (note) s.notes.push(note);
      if (r && r.more) { await putState(deps, "morning", JSON.stringify(s)); return name; }      // ההמשך בדקה הבאה, עד TRIES פעמים
    }
    s.stage++; s.tries = 0;
  } else { if (!await say(deps, ["הבוקר של המסחר:", ...s.notes, "", "כלי סינון, לא ייעוץ השקעות."].join("\n").slice(0, 4000)) && ++s.tries <= TRIES) return "send failed"; s.done = true; }
  await putState(deps, "morning", JSON.stringify(s));
  return name || "done";
}
// כל דקה בשעות המסחר
export async function minuteTick(deps) {
  if (!await cloudTrades(deps)) return "off";
  const r = await jobTick(deps);
  if (r) { await say(deps, resultText("momentum", r).slice(0, 4000)); return "job"; }
  return morningTick(deps);
}
