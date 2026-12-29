// הבוט בענן. טלגרם שולח לכאן כל הודעה (webhook), ולכן הבוט עונה גם כשהמחשב כבוי.
// ‏/link ו-/summary מטופלות כאן. כל מה שנוגע להוראות עובר בתור למחשב (tg_loop ב-app.py), שרק הוא שולח אותן.
import { HOST, FUNDS, accounts, alpacaGet, blankPage, compareFunds, flatten, holidays, israelToday, isWeekday, num, saveLink, sha, verifySigned } from "./core.js";

const ONLINE_MS = 45e3, WAIT_STEPS = 10, WAIT_MS = 2000, POLL_STEPS = 20, POLL_MS = 1000;
const LAPTOP = ["/plan", "/swing", "/graham", "/momentum", "/ratings"];
const HELP = "פקודות: /plan - כל התוכניות לאישור; /swing, /graham - תוכנית אחת; /momentum - איזון חודשי; /ratings - בדיקת דירוגי אנליסטים; "
  + "/summary - סיכום היום; /link - קישורי כניסה חדשים לשני המסכים.\nשום פקודה לא נשלחת בלי לחיצה על אישור.";
const OFF = "המחשב כבוי או לא מחובר, ולכן הפקודה לא בוצעה ושום הוראה לא נשלחה. נסה שוב כשהוא דולק.";
const reply = (status, body) => ({ status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

// הסוד של ה-webhook נגזר מהטוקן של הבוט, כמו _webhook_secret ב-app.py
export const webhookSecret = token => sha(`gd-webhook|${token}`);

async function tg(deps, method, payload) {
  try {
    const r = await deps.fetch(`https://api.telegram.org/bot${deps.cfg.TELEGRAM_BOT_TOKEN}/${method}`, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15000) });
    const j = await r.json();
    return j.ok ? j.result : null;
  } catch { return null; }
}
const say = (deps, text, extra) => tg(deps, "sendMessage", { chat_id: deps.cfg.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true, ...extra });

async function sendSummary(deps, day) {
  const text = await daySummary(deps, day);
  return await say(deps, text, { parse_mode: "HTML" })
    || say(deps, text.replace(/<\/?(b|pre)>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
}

async function online(deps) {
  const r = await deps.db.prepare("SELECT value FROM state WHERE key = 'laptop'").bind().first();
  return !!r && deps.now() - Number(r.value) < ONLINE_MS;
}
const tellOffline = (deps, u) => u.callback_query
  ? tg(deps, "answerCallbackQuery", { callback_query_id: u.callback_query.id, text: OFF, show_alert: true }) : say(deps, OFF);

// המחשב צריך לאשר קבלה תוך 20 שניות. אחרי זה הפקודה מתבטלת, כדי שלחיצה ישנה לא תבוצע פתאום
async function waitForLaptop(deps, u) {
  for (let i = 0; i < WAIT_STEPS; i++) {
    await deps.sleep(WAIT_MS);
    const r = await deps.db.prepare("SELECT state FROM updates WHERE uid = ?").bind(u.update_id).first();
    if (!r || r.state !== 0) return;
  }
  const r = await deps.db.prepare("UPDATE updates SET state = 2 WHERE uid = ? AND state = 0").bind(u.update_id).run();
  if (r.meta.changes) await tellOffline(deps, u);
}

async function cloudLink(deps) {
  const tok = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, "-").replace(/\//g, "_");
  await saveLink(deps, await sha(tok));
  await say(deps, `קישורי כניסה חדשים:\n\nמסך המסחר (מאפשר לשלוח פקודות):\nהמחשב כבוי או לא מחובר, ולכן המסך הזה לא זמין. הקישור הקודם שלו עדיין תקף.\n\n`
    + `מסך הצפייה (בלי פקודות, עובד גם כשהמחשב כבוי):\nhttps://${HOST}/?t=${tok}\n\n`
    + "אל תעביר את הקישורים הלאה. קישור חדש מבטל את הקודם של אותו מסך: מכשיר מאושר שייכנס עם קישור ישן יוסר עד שייכנס עם החדש.");
}

async function onUpdate(deps, u) {
  const chat = String(deps.cfg.TELEGRAM_CHAT_ID || ""), m = u.message, cq = u.callback_query;
  if (!chat || !Number.isInteger(u.update_id)) return;
  if (cq ? String(cq.from && cq.from.id) !== chat : !m || String(m.chat && m.chat.id) !== chat) return;
  const cmd = cq ? "" : String(m.text || "").trim().split("@")[0].toLowerCase();
  if (!cq && !cmd.startsWith("/")) return;
  const on = await online(deps), queue = on && (cq || LAPTOP.includes(cmd) || cmd === "/link");
  await deps.db.prepare("DELETE FROM updates WHERE at < ?").bind(deps.now() - 864e5).run();
  // טלגרם שולח שוב הודעה שלא קיבלה תשובה. אותו מספר לא מטופל פעמיים
  const r = await deps.db.prepare("INSERT OR IGNORE INTO updates (uid, body, at, state) VALUES (?, ?, ?, ?)")
    .bind(u.update_id, queue ? JSON.stringify(u) : "", deps.now(), queue ? 0 : 1).run();
  if (!r.meta.changes) return;
  if (queue) return waitForLaptop(deps, u);
  if (cq || LAPTOP.includes(cmd)) return tellOffline(deps, u);
  if (cmd === "/link") return cloudLink(deps);
  if (cmd === "/summary") {
    try { if (!await sendSummary(deps, (await marketClock(deps)).day)) throw new Error("השליחה נכשלה"); }
    catch (e) { await say(deps, `הסיכום לא הוכן: ${e.message}`); }
    return;
  }
  await say(deps, HELP);
}

// המחשב: {at, sig} ממתין לפקודות עד 20 שניות. {at, sig, accept:[...]} לוקח אותן לטיפול, כל אחת פעם אחת
async function laptopPoll(deps, m) {
  if (Array.isArray(m.accept)) {
    const mine = [];
    for (const uid of m.accept.filter(Number.isInteger).slice(0, 20)) {
      const r = await deps.db.prepare("UPDATE updates SET state = 1 WHERE uid = ? AND state = 0").bind(uid).run();
      if (r.meta.changes) mine.push(uid);
    }
    return reply(200, { ok: true, accepted: mine });
  }
  await deps.db.prepare("INSERT INTO state (key, value) VALUES ('laptop', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(deps.now())).run();
  for (let i = 0; i < POLL_STEPS; i++) {
    const { results } = await deps.db.prepare("SELECT body FROM updates WHERE state = 0 ORDER BY at, uid LIMIT 20").bind().all();
    if (results.length) return reply(200, { ok: true, updates: results.map(x => JSON.parse(x.body)) });
    if (m.wait === false) break;
    await deps.sleep(POLL_MS);
  }
  return reply(200, { ok: true, updates: [] });
}

// מחזיר null אם הבקשה לא שייכת לבוט
export async function handleBot(req, deps) {
  if (req.host !== HOST || req.method !== "POST" || !deps.cfg.TELEGRAM_BOT_TOKEN) return null;
  if (req.path === "/tg") {
    if (await sha(req.tgSecret || "") !== await sha(await webhookSecret(deps.cfg.TELEGRAM_BOT_TOKEN))) return blankPage(401);
    let u; try { u = JSON.parse(req.body); } catch { return reply(200, {}); }
    deps.later(onUpdate(deps, u || {}).catch(e => console.error("tg", e && e.name)));
    return reply(200, {});
  }
  if (req.path === "/" && req.query === "?t=bot") {
    const m = await verifySigned(deps, req.body, m => `gd-bot-poll|${m.at}`);
    return m ? laptopPoll(deps, m) : null;      // לא חתום: ממשיך ל-handle, שסופר ניחוש
  }
  return null;
}

// ---------- סיכום יומי (זהה ל-day_summary ב-app.py) ----------
async function marketClock(deps) {
  const a = accounts(deps.cfg)[0]; if (!a) throw new Error("מפתחות אלפקה לא הוזנו");
  const c = await alpacaGet(deps, a, "/v2/clock"), ts = String(c.timestamp);
  return { open: c.is_open, day: ts.slice(0, 10), time: ts.slice(11, 16) };
}
const ltr = t => `\u2066${t}\u2069`;
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const money = (v, sign) => (v < 0 ? "-" : sign ? "+" : "") + "$" + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 });
const signed = v => (v < 0 || Object.is(v, -0) ? "" : "+") + v.toFixed(2);
const dot = v => !v ? "⚪" : v > 0 ? "🟢" : "🔴";
const nice = d => d.split("-").reverse().join(".");
const ENG = { swing: "Swing", graham: "Graham", momentum: "Moment", main: "Main" };

export async function daySummary(deps, day) {
  const accts = accounts(deps.cfg), lines = [`📊 <b>סיכום יום מסחר · ${ltr(nice(day))}</b>`], table = [], starts = [];
  const soft = p => p.catch(() => null);
  const data = await Promise.all(accts.map(a => Promise.all([
    alpacaGet(deps, a, "/v2/account").catch(e => ({ failed: e.message })), soft(alpacaGet(deps, a, "/v2/positions")),
    soft(alpacaGet(deps, a, `/v2/orders?status=closed&limit=200&nested=true&after=${day}T00:00:00Z`)),
    soft(alpacaGet(deps, a, "/v2/account/portfolio/history?period=1A&timeframe=1D"))])));
  accts.forEach((a, i) => {
    const [acct, pos, orders, hist] = data[i], label = esc(a.label);
    if (acct.failed) { lines.push("", `<b>${label}</b>: ${esc(acct.failed)}`); return; }
    const eq = num(acct.equity) || 0, last = num(acct.last_equity) || eq, chg = eq - last, pct = last ? chg / last * 100 : 0;
    const he = (hist && hist.equity) || [], ts = he.length ? ((hist && hist.timestamp) || []).slice(-he.length) : [], k = he.findIndex(v => v > 0);
    const start = k >= 0 && ts[k] ? he[k] : null, ret = start ? (eq / start - 1) * 100 : null;
    if (start) starts.push(new Date(ts[k] * 1000).toISOString().slice(0, 10));
    lines.push("", `<b>${label}</b>  ${ltr(money(eq))}`, `היום: ${dot(chg)} ${ltr(`${money(chg, true)} (${signed(pct)}%)`)}`);
    if (ret !== null) { lines.push(`מההתחלה: ${dot(ret)} ${ltr(`${signed(ret)}%`)}`); table.push([ENG[a.id] || a.id, ret, pct, !!ENG[a.id]]); }
    lines.push(`${Array.isArray(pos) ? pos.length : "?"} פוזיציות · מזומן ${ltr(money(num(acct.cash) || 0))}`);
    const fills = flatten(orders || []).filter(o => o.status === "filled" && String(o.filled_at || "").slice(0, 10) === day);
    const px = o => (num(o.filled_avg_price) || 0).toFixed(2), sells = t => fills.filter(o => o.side === "sell" && t.includes(o.type)).map(o => ltr(`${o.symbol} @${px(o)}`));
    for (const [name, items] of [["🛒 נקנו", fills.filter(o => o.side === "buy").map(o => ltr(`${o.symbol} ${o.filled_qty}@${px(o)}`))],
      ["🛑 סטופ הופעל", sells(["stop", "stop_limit"])], ["🎯 יעד הושג", sells(["limit"])], ["💵 נמכרו", sells(["market"])]])
      if (items.length) lines.push(`${name}: ${items.join(" · ")}`);
  });
  const sims = starts.length ? ((await soft(compareFunds(deps, accts[0], starts.sort()[0], day))) || []).filter(r => !r.error) : [];
  for (const s of sims) table.push([s.symbol, s.ret * 100, s.equity - s.day_change ? s.day_change / (s.equity - s.day_change) * 100 : 0, false]);
  if (table.length) {
    const head = `🏁 <b>השוואה${sims.length ? ` מ-${ltr(nice(sims[0].since))}` : ""}</b>${sims.length ? "\nקרנות סל בהדמיה, 1,000$ בכל אחת" : ""}`;
    const rows = [" ".repeat(7) + "total".padStart(8) + "today".padStart(9)];
    for (const [name, ret, pct, real] of table.sort((x, y) => y[1] - x[1]))
      rows.push((esc(name).slice(0, 6) + (real ? "*" : " ")).padEnd(7) + signed(ret).padStart(7) + "%" + signed(pct).padStart(8) + "%");
    lines.push("", head, `<pre>${rows.join("\n")}</pre>`, "* החשבונות האמיתיים, מהיום הראשון שהיה בהם כסף. כלי סינון, לא ייעוץ השקעות.");
  }
  return lines.join("\n");
}

// כמה פעמים אחרי הסגירה, כדי שתקלה רגעית לא תבלע את הסיכום. נשלח פעם אחת ליום מסחר
export async function summaryTick(deps) {
  const info = await tg(deps, "getWebhookInfo", {});
  if (!info || info.url !== `https://${HOST}/tg`) return "off";        // הבוט רץ מהמחשב, והוא שולח את הסיכום
  const c = await marketClock(deps);
  if (c.open || c.time < "16:10" || !isWeekday(c.day) || holidays(+c.day.slice(0, 4)).has(c.day)) return "skip";
  const key = `summary:${c.day}`;
  const r = await deps.db.prepare("INSERT OR IGNORE INTO state (key, value) VALUES (?, ?)").bind(key, String(deps.now())).run();
  if (!r.meta.changes) return "sent before";
  let ok = false;
  try { ok = !!await sendSummary(deps, c.day); } finally { if (!ok) await deps.db.prepare("DELETE FROM state WHERE key = ?").bind(key).run(); }
  return ok ? "sent" : "failed";
}
