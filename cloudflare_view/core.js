// המסך בענן: קריאה, חישובים וכניסה. כל הקריאות לאלפקה בקובץ הזה הן GET. ההוראות נשלחות רק ב-trade.js.
// החישובים זהים ל-app.py (live_row), swing.py ו-exit_orders.py.
export const HOST = "view.graham-daily.trade", MAIN = "graham-daily.trade";      // הבוט והמחשב פונים רק ל-HOST
export const COOKIE = "gd_device";
const PAPER = "https://paper-api.alpaca.markets", LIVE = "https://api.alpaca.markets";
// רק הסווינג יכול להיות בחשבון אמיתי (מזהה שלא מתחיל ב-PK). כל השאר תמיד בנייר
export const base = a => a.live ? LIVE : PAPER;
const DATA = "https://data.alpaca.markets";
const POSITIONS_CSV = "https://raw.githubusercontent.com/YosefAbramovitz/graham-daily/main/positions.csv";
export const REPO_RAW = "https://raw.githubusercontent.com/YosefAbramovitz/graham-daily/main/";
const TECH_COMMITS = "https://api.github.com/repos/YosefAbramovitz/graham-daily/commits?path=tech_results.csv&per_page=1";
const ACCOUNTS = [["swing", "סווינג", "ALPACA_SWING"], ["graham", "גראהם", "ALPACA_GRAHAM"],
  ["momentum", "מומנטום", "ALPACA_MOMENTUM"], ["book", "ספר (ניסוי)", "ALPACA_BOOK"]];
const PROFIT_TARGET = 0.5, GRAHAM_HOLD = 365, SWING_HOLD = 20, EXPIRY_WARN = 14;
const LIST_STALE_DAYS = 4;          // הסריקה רצה שלישי עד שבת, אז עד שלושה ימים ומשהו זה תקין
const SIGN_MINUTES = 5, LINKS_KEEP = 200, FAIL_LIMIT = 5, FAIL_MINUTES = 15;      // כמו ב-app.py
const DEVICE_DAYS = 400;            // המקסימום שדפדפן מכבד
const MOMENTUM_WHY = "מומנטום: בלי יעד ובלי סטופ - יוצאת באיזון החודשי אם ירדה מ-20 המובילות";
const BOOK_WHY = "תוכנית הספר: בלי יעד ובלי מועד - יציאה רק בסטופ הנגרר (שפל 20 יום)";

// ---------- הגדרות ----------
export function parseEnv(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}
// המפתחות יכולים להיות משתנים נפרדים ב-Cloudflare, או כולם יחד בסוד APP_ENV
export function envConfig(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (/^(ALPACA|TELEGRAM)_/.test(k) && typeof v === "string") out[k] = v.trim();
  return { ...out, ...parseEnv(env.APP_ENV) };
}
export function accounts(cfg) {
  return ACCOUNTS.filter(([, , p]) => cfg[p + "_KEY_ID"] && cfg[p + "_SECRET_KEY"])
    .map(([id, label, p]) => { const key = cfg[p + "_KEY_ID"], live = id === "swing" && !key.startsWith("PK");
      return { id, label: live ? label + " · לייב" : label, live, key, secret: cfg[p + "_SECRET_KEY"] }; });
}

// ---------- תאריכים (מחרוזות YYYY-MM-DD) ----------
export const num = v => { if (v === null || v === undefined || v === "") return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
const round = (x, d) => { const f = 10 ** d; return Math.round((x + Number.EPSILON) * f) / f; };
const day = ts => { const s = String(ts || "").slice(0, 10); return /^\d{4}-\d\d-\d\d$/.test(s) ? s : null; };
const toMs = d => Date.parse(d + "T00:00:00Z");
const fromMs = ms => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => fromMs(toMs(d) + n * 864e5);
const diff = (a, b) => Math.round((toMs(a) - toMs(b)) / 864e5);
const wd = d => (new Date(toMs(d)).getUTCDay() + 6) % 7;            // שני = 0, כמו ב-Python
const iso = (y, m, d) => fromMs(Date.UTC(y, m - 1, d));
export const israelToday = now => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(now));

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = b >> 2, e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = c >> 2, k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return iso(y, Math.floor((h + l - 7 * m + 114) / 31), (h + l - 7 * m + 114) % 31 + 1);
}
const observed = d => wd(d) === 5 ? addDays(d, -1) : wd(d) === 6 ? addDays(d, 1) : d;
const nth = (y, m, w, n) => { const d = iso(y, m, 1); return addDays(d, (w - wd(d) + 7) % 7 + 7 * (n - 1)); };
const last = (y, m, w) => { const d = fromMs(Date.UTC(y, m, 0)); return addDays(d, -((wd(d) - w + 7) % 7)); };
const holidayCache = {};
export function holidays(y) {
  if (holidayCache[y]) return holidayCache[y];
  const h = new Set([nth(y, 1, 0, 3), nth(y, 2, 0, 3), addDays(easter(y), -2), last(y, 5, 0),
    observed(iso(y, 7, 4)), nth(y, 9, 0, 1), nth(y, 11, 3, 4), observed(iso(y, 12, 25))]);
  const ny = iso(y, 1, 1);
  if (wd(ny) !== 5) h.add(observed(ny));
  if (y >= 2022) h.add(observed(iso(y, 6, 19)));
  return holidayCache[y] = h;
}
export const isWeekday = d => wd(d) < 5;
export const isTrading = d => wd(d) < 5 && !holidays(+d.slice(0, 4)).has(d);
export function exitDate(entry) {
  let d = entry;
  while (!isTrading(d)) d = addDays(d, 1);
  for (let c = 1; c < SWING_HOLD;) { d = addDays(d, 1); if (isTrading(d)) c++; }
  return d;
}
function tradingDaysBetween(a, b) { let n = 0; for (let d = a; d <= b; d = addDays(d, 1)) if (isTrading(d)) n++; return n; }

// ---------- פקודות ----------
export function flatten(orders) {
  const out = [];
  for (const o of orders || []) if (o && typeof o === "object") out.push(o, ...flatten(o.legs));
  return out;
}
const exitOrders = (flat, sym) => (flat || []).filter(o => String(o.symbol || "").toUpperCase() === sym && o.side === "sell");
function exitState(flat, sym, today) {
  if (!flat) return { exit_state: "unknown", exit_days_left: null };
  const mine = exitOrders(flat, sym);
  if (!mine.length) return { exit_state: "none", exit_days_left: null };
  const days = mine.map(o => day(o.expires_at)).filter(Boolean).sort();
  if (!days.length) return { exit_state: "ok", exit_days_left: null };
  const left = diff(days[0], today);
  return { exit_state: left <= EXPIRY_WARN ? "expiring" : "ok", exit_days_left: left };
}
export function fillDates(orders) {
  const out = {}, stopped = new Set();
  for (const o of orders || []) {
    const s = String(o.symbol || "").toUpperCase(), d = day(o.filled_at);
    if (!s || stopped.has(s) || !d) continue;
    if (o.side === "sell") { if (out[s]) stopped.add(s); continue; }
    out[s] = d;
  }
  return out;
}
export function swingEntries(orders) {
  const out = {}, sold = new Set();
  for (const o of orders || []) {
    const s = String(o.symbol || "").toUpperCase();
    if (!s || !o.filled_at || out[s] || sold.has(s)) continue;
    if (o.side !== "sell" && String(o.client_order_id || "").startsWith("swing-")) out[s] = day(o.filled_at);
    else sold.add(s);
  }
  return out;
}
function legs(o) {
  const l = o.legs || [], t = l.find(x => x.type === "limit" && x.limit_price), s = l.find(x => x.stop_price);
  return [t ? num(t.limit_price) : null, s ? num(s.stop_price) : null];
}
export function csvDates(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/), h = (lines.shift() || "").split(",").map(x => x.trim());
  const t = h.indexOf("ticker"), e = h.indexOf("entry_date"), out = {};
  if (t < 0 || e < 0) return out;
  for (const line of lines) { const c = line.split(","), d = day((c[e] || "").trim()); if (c[t] && c[t].trim() && d) out[c[t].trim().toUpperCase()] = d; }
  return out;
}

// ---------- שורת פוזיציה ----------
export function liveRow(p, quote, ent, fromCsv, open, today, acct, swings) {
  const sym = p.symbol, qty = num(p.qty) || 0, entry = num(p.avg_entry_price) || 0;
  const lastP = num(quote && quote.p) || num(p.current_price) || 0, prev = num(p.lastday_price);
  const gain = entry ? lastP / entry - 1 : 0;
  let target = entry ? round(entry * (1 + PROFIT_TARGET), 2) : null, due = ent ? addDays(ent, GRAHAM_HOLD) : null;
  const exits = exitOrders(open, sym);
  const st = exits.find(o => o.stop_price), li = exits.find(o => o.type === "limit" && o.limit_price);
  let action = "החזקה", sw = swings[sym]; const why = [];
  if (acct === "momentum") { sw = null; due = null; target = null; why.push(MOMENTUM_WHY); }
  else if (acct === "book") { action = "ספר"; due = null; target = null; why.push(BOOK_WHY); }
  else if (sw) {
    ent = sw; due = exitDate(sw); target = null;
    if (today > due) { action = "מכירה"; why.push(`סווינג: חלף מועד היציאה ${due}`); }
    else if (today === due) { action = "מכירה היום"; why.push(`סווינג: היום ה-${SWING_HOLD}, יציאה בסגירה`); }
    else { action = "סווינג"; why.push(`סווינג: יום ${tradingDaysBetween(sw, today)} מתוך ${SWING_HOLD}, יציאה ב-${due}`); }
  } else {
    if (gain >= PROFIT_TARGET) { action = "מכירה"; why.push(`הרווח ${(gain * 100).toFixed(0)}% מעל יעד ה-50%`); }
    if (due && today > due) { action = "מכירה"; why.push(`חלף המועד ${due}`); }
    else if (due && action === "החזקה" && diff(due, today) <= 90) action = "מתקרב למועד";
    if (action === "החזקה" && gain >= 0.4) action = "מתקרב ליעד";
    if (!ent) why.push("אין תאריך כניסה"); else if (!fromCsv) why.push("תאריך הכניסה מאלפקה");
  }
  return { ticker: sym, qty, entry, last: lastP, value: round(qty * lastP, 2), cost: round(qty * entry, 2),
    pl: round(qty * (lastP - entry), 2), gain: round(gain, 4),
    day_change: prev ? round(lastP / prev - 1, 4) : null, day_pl: prev ? round(qty * (lastP - prev), 2) : null,
    target, exit_limit: li ? num(li.limit_price) : null, stop: st ? num(st.stop_price) : null,
    progress: entry && !sw && target ? round(gain / PROFIT_TARGET, 4) : null,
    swing: !!sw, momentum: acct === "momentum", entry_date: ent || null, held_days: ent ? diff(today, ent) : null,
    deadline: due, deadline_days: due ? diff(due, today) : null, action, why: why.join("; "), ...exitState(open, sym, today) };
}

// ---------- אלפקה: קריאה בלבד ----------
// מחירים ושעון השוק זהים בכל החשבונות, ולכן מפתח שנדחה מוחלף במפתח של חשבון אחר.
// קריאת חשבון לא מוחלפת לעולם: כל מפתח פותח רק את החשבון שלו.
async function alpaca(deps, a, path, tried = [a.id]) {
  const url = path.startsWith("/") ? base(a) + path : path; let r;
  try {
    r = await deps.fetch(url, { method: "GET", headers: { "APCA-API-KEY-ID": a.key, "APCA-API-SECRET-KEY": a.secret }, signal: AbortSignal.timeout(15000) });
  } catch { throw new Error("אין חיבור לאלפקה"); }
  if (r.status === 401 && (url.startsWith(DATA) || path === "/v2/clock")) {
    const b = accounts(deps.cfg).find(x => !tried.includes(x.id));
    if (b) return alpaca(deps, b, path, [...tried, b.id]);
  }
  if (r.status === 401) throw new Error(`אלפקה דחתה את המפתח של חשבון ${a.label} (401). `
    + (a.live ? "המזהה לא מתחיל ב-PK, ולכן נבדק מול החשבון האמיתי, וגם שם נדחה." : a.key.startsWith("PK") ? "הסוד לא מתאים למזהה, או שהמפתח הוחלף באלפקה." : "המזהה לא מתחיל ב-PK, ולכן הוא לא של חשבון נייר."));
  if (!r.ok) throw new Error(`אלפקה השיבה ${r.status}`);
  return r.json();
}
export const alpacaGet = (deps, a, path) => alpaca(deps, a, path);
export const isSwing = o => String(o.client_order_id || "").startsWith("swing-");
export const alpacaData = (deps, a, path) => alpaca(deps, a, DATA + path);
const soft = p => p.catch(() => null);
const sum = (rows, k) => round(rows.reduce((s, r) => s + r[k], 0), 2);
function balance(a) {
  const eq = num(a && a.equity), le = num(a && a.last_equity);
  return { equity: eq, cash: num(a && a.cash), buying_power: num(a && a.buying_power),
    day_pl: eq !== null && le ? round(eq - le, 2) : null, day_pct: eq !== null && le ? round(eq / le - 1, 4) : null };
}
export async function view(deps, accts, want) {
  const a = accts.find(x => x.id === want) || accts[0], today = israelToday(deps.now());
  const get = p => alpaca(deps, a, p);
  const [pos, clock, open, all, csv, ...accs] = await Promise.all([
    get("/v2/positions"), soft(get("/v2/clock")), soft(get("/v2/orders?status=open&limit=500&nested=true")),
    soft(get("/v2/orders?status=all&limit=500&direction=desc&nested=true")),
    a.id === "graham" ? soft(deps.fetch(POSITIONS_CSV, { cf: { cacheTtl: 600 } }).then(r => r.ok ? r.text() : "")) : null,
    ...accts.map(x => soft(alpaca(deps, x, "/v2/account")))]);
  const mine = accs[accts.indexOf(a)];
  if (mine && mine.status === "ACCOUNT_CLOSED") throw new Error("החשבון הזה סגור באלפקה. צריך לעדכן את המפתחות.");
  const syms = pos.map(p => p.symbol);
  const q = syms.length ? await soft(alpaca(deps, a, `${DATA}/v2/stocks/trades/latest?symbols=${encodeURIComponent(syms.join(","))}`)) : null;
  const flatOpen = open ? flatten(open) : null, closed = flatten(all || []);
  const csvD = csvDates(csv), fills = fillDates(closed), swings = swingEntries(closed);
  const rows = pos.map(p => liveRow(p, q && q.trades && q.trades[p.symbol], csvD[p.symbol] || fills[p.symbol] || null,
    !!csvD[p.symbol], flatOpen, today, a.id, swings)).filter(r => !a.live || r.swing).sort((x, y) => (y.value || 0) - (x.value || 0));       // בלייב: רק מה שהסווינג קנה
  const row = o => { const [target, stop] = legs(o); return { id: o.id, ticker: o.symbol, side: o.side, status: o.status, type: o.type, qty: o.qty,
    notional: o.notional, filled_qty: o.filled_qty, limit_price: o.limit_price, stop_price: o.stop_price, filled_avg_price: o.filled_avg_price,
    tif: o.time_in_force, submitted_at: o.submitted_at, filled_at: o.filled_at, target, stop }; };
  const since = addDays(today, -30);
  return { now: new Date(deps.now()).toISOString(), acct: a.id, live: a.live, others: pos.length - rows.length,
    accounts: accts.map((x, i) => { const b = balance(accs[i]); return { id: x.id, label: x.label, equity: b.equity, day_pl: b.day_pl }; }),
    market_open: clock ? clock.is_open : null, next_open: clock ? clock.next_open : null, next_close: clock ? clock.next_close : null,
    account: balance(mine), totals: { value: sum(rows, "value"), cost: sum(rows, "cost"), pl: sum(rows, "pl") },
    orders_ok: !!open, history_ok: !!all, rows, pending: (open || []).filter(o => o.side === "buy" && (!a.live || isSwing(o))).map(row),
    orders: (all || []).filter(o => o.status !== "canceled" && (day(o.submitted_at) || "") >= since).slice(0, 100).map(row) };
}

// חשבון שלא נטען: עדיין מציגים את שאר הלשוניות, כדי שאפשר יהיה לעבור לחשבון אחר
async function viewFailed(deps, accts, want, error) {
  const accs = await Promise.all(accts.map(x => soft(alpaca(deps, x, "/v2/account"))));
  return { error, acct: (accts.find(x => x.id === want) || accts[0]).id,
    accounts: accts.map((x, i) => { const b = balance(accs[i]); return { id: x.id, label: x.label, equity: b.equity, day_pl: b.day_pl }; }) };
}

// ---------- השוואת חשבונות (זהה ל-api_compare ב-app.py ול-spy_sim.py) ----------
const FUND_CASH = 1000;
// להשאיר זהה ל-spy_sim.FUNDS. SPY ראשונה: רק היא נכנסת לגרף לצד החשבונות
export const FUNDS = [
  ["SPY", "S&P 500", "SPDR S&P 500"],
  ["SMH", "שבבים", "VanEck Semiconductor"],
  ["GDX", "מכרות זהב", "VanEck Gold Miners"],
  ["XLK", "טכנולוגיה", "Technology Select Sector SPDR"],
  ["COPX", "מכרות נחושת", "Global X Copper Miners"],
  ["XLE", "אנרגיה", "Energy Select Sector SPDR"],
  ["SLV", "כסף", "iShares Silver Trust"],
  ["GLD", "זהב", "SPDR Gold Shares"],
  ["AIQ", "בינה מלאכותית", "Global X Artificial Intelligence & Technology"],
  ["PPA", "ביטחוניות", "Invesco Aerospace & Defense"],
  ["CIBR", "סייבר", "First Trust NASDAQ Cybersecurity"]];
function maxDrawdown(values) {
  let peak = 0, mdd = 0;
  for (const v of values) { peak = Math.max(peak, v); if (peak) mdd = Math.min(mdd, v / peak - 1); }
  return mdd;
}
export function accountRow(a, acct, hist, closed, pos) {
  const eq = ((hist && hist.equity) || []).filter(Boolean), all = (hist && hist.timestamp) || [];
  const ts = eq.length ? all.slice(-eq.length) : [];
  const points = [];
  for (let i = 0; i < Math.min(ts.length, eq.length); i++) if (eq[i] > 0) points.push([fromMs(ts[i] * 1000), round(Number(eq[i]), 2)]);
  const equity = num(acct.equity) || 0, start = points.length ? points[0][1] : equity;
  const fills = Array.isArray(closed) ? closed.filter(o => o.filled_at) : null;
  return { id: a.id, label: a.label, equity, cash: num(acct.cash), ret: start ? equity / start - 1 : null,
    maxdd: maxDrawdown([...points.map(p => p[1]), equity]), positions: Array.isArray(pos) ? pos.length : null,
    buys: fills && fills.filter(o => o.side === "buy").length, sells: fills && fills.filter(o => o.side === "sell").length,
    since: points.length ? points[0][0] : null, points, history_ok: !!hist };
}
export function fundRow([sym, name, fund], bars, since, live, today = "9999") {
  const row = { id: sym, label: name, symbol: sym, fund, sim: true };
  const pts = (bars || []).map(b => [String(b.t).slice(0, 10), Number(b.c)]).filter(p => p[0] >= since && p[1] > 0);
  if (!pts.length) return { ...row, error: `אין נתונים ל-${sym}` };
  const shares = FUND_CASH / pts[0][1], points = pts.map(p => [p[0], round(shares * p[1], 2)]);
  const equity = shares * (live > 0 ? live : pts[pts.length - 1][1]);
  return { ...row, equity: round(equity, 2), ret: equity / FUND_CASH - 1, maxdd: maxDrawdown([...points.map(p => p[1]), equity]),
    day_change: round(equity - ((points.filter(p => p[0] < today).pop() || [])[1] ?? FUND_CASH), 2), since: pts[0][0], points: sym === "SPY" ? points : [] };
}
// חשבון אחד בכל בקשה: מגבלת העיבוד בתוכנית החינמית היא לבקשה, ותקלה בחשבון אחד לא מפילה את האחרים
export async function compareAccount(deps, a) {
  const get = p => alpaca(deps, a, p);
  const [acct, hist, closed, pos] = await Promise.all([get("/v2/account"), soft(get("/v2/account/portfolio/history?period=1A&timeframe=1D")),
    soft(get("/v2/orders?status=closed&limit=500&direction=desc")), soft(get("/v2/positions"))]);
  if (acct.status === "ACCOUNT_CLOSED") throw new Error("החשבון הזה סגור באלפקה. צריך לעדכן את המפתחות.");
  return { ...accountRow(a, acct, hist, closed, pos), live: a.live };
}
export async function compareFunds(deps, a, since, today = israelToday(deps.now())) {
  const symbols = FUNDS.map(f => f[0]).join(",");
  const load = async feed => {
    const bars = {}; let token = "";
    for (let i = 0; i < 5; i++) {
      const q = new URLSearchParams({ symbols, timeframe: "1Day", start: since, adjustment: "all", feed, limit: "10000" });
      if (feed === "sip") q.set("end", new Date(deps.now() - 16 * 6e4).toISOString());   // בלי מנוי, SIP חסום ל-15 הדקות האחרונות
      if (token) q.set("page_token", token);
      const r = await alpaca(deps, a, `${DATA}/v2/stocks/bars?${q}`);
      for (const [s, b] of Object.entries(r.bars || {})) (bars[s] = bars[s] || []).push(...b);
      if (!(token = r.next_page_token)) return bars;
    }
    throw new Error("יותר מדי נתונים מאלפקה");
  };
  const [bars, live] = await Promise.all([load("sip").catch(() => load("iex")),
    soft(alpaca(deps, a, `${DATA}/v2/stocks/trades/latest?symbols=${encodeURIComponent(symbols)}`))]);
  return FUNDS.map(f => fundRow(f, bars[f[0]], since, num(live && live.trades && live.trades[f[0]] && live.trades[f[0]].p), today));
}

// ---------- רשימת מעקב (השדות כמו ב-_parse_watch ב-app.py) ----------
export function parseCsv(text) {
  const rows = []; let row = [], cell = "", quoted = false;
  const s = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  const head = (rows.shift() || []).map(h => h.trim());
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}
export const watchRows = text => parseCsv(text).filter(r => r.ticker).map(r => ({
  ticker: r.ticker.toUpperCase(), name: r.name || "", sector: r.sector || "", signal: r.signal || "", signal_kind: r.signal_kind || "",
  price: num(r.price), rsi: num(r.rsi), quality_score: num(r.quality_score), ebit_ev: num(r.ebit_ev), atr_pct: num(r.atr_pct), value_rank: num(r.value_rank),
  momentum_12_1: num(r.momentum_12_1), value_top: r.value_top === "כן" }));
// הזמן נכתב ב-technical.yml. עד שהקובץ נוצר, או אם הוא חסר: זמן ה-commit של הרשימה
async function listDate(deps) {
  const get = async (url, headers) => { const r = await deps.fetch(url, { headers, cf: { cacheTtl: 600 }, signal: AbortSignal.timeout(10000) }); return r.ok ? r.json() : null; };
  const meta = await soft(get(REPO_RAW + "tech_meta.json", {}));
  const at = meta ? meta.at : ((await soft(get(TECH_COMMITS, { Accept: "application/vnd.github+json", "User-Agent": "cloudflare-worker" }))) || [])[0]?.commit?.committer?.date;
  return Number.isFinite(Date.parse(at)) ? at : null;
}
export async function watchlist(deps, a) {
  const [text, as_of] = await Promise.all([
    soft(deps.fetch(REPO_RAW + "tech_results.csv", { cf: { cacheTtl: 300 }, signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.text() : "")), listDate(deps)]);
  const rows = watchRows(text);
  if (!rows.length) throw new Error("רשימת המעקב לא נטענה מ-GitHub");
  const q = await soft(alpaca(deps, a, `${DATA}/v2/stocks/trades/latest?symbols=${encodeURIComponent(rows.map(r => r.ticker).join(","))}`));
  for (const r of rows) r.last = num(q && q.trades && q.trades[r.ticker] && q.trades[r.ticker].p);
  return { rows, as_of, stale: !as_of || deps.now() - Date.parse(as_of) > LIST_STALE_DAYS * 864e5, quotes_ok: !!q };
}

// ---------- אותות סווינג ודירוגי אנליסטים (swing_scan.py, רץ ב-GitHub Actions) ----------
const repoJson = (deps, name) => deps.fetch(REPO_RAW + name, { cf: { cacheTtl: 300 }, signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.json() : null);
export const swingScan = deps => soft(repoJson(deps, "swing_scan.json"));
export const ratingsFile = deps => soft(repoJson(deps, "ratings_recent.json"));
// יום המסחר האחרון שנסגר. שלוש שעות חסד: הסריקה מתחילה אחרי הסגירה ו-GitHub מאחר
export function lastClosed(now, hours = 7) {
  const ny = new Date(now - hours * 36e5).toISOString(); let d = ny.slice(0, 10);
  if (!isTrading(d) || ny.slice(11, 16) < "16:15") do d = addDays(d, -1); while (!isTrading(d));
  return d;
}
export async function swingSignals(deps, a) {
  const s = await swingScan(deps);
  if (!s || !Array.isArray(s.rows)) throw new Error("סריקת הסווינג לא נטענה מ-GitHub");
  const rows = s.rows.map(r => ({ ticker: r.ticker, close: r.close, rsi: r.rsi, quality: r.quality, mom: r.mom, stop_dist: r.stop_dist, sector: r.sector, alone: r.alone }));
  const q = rows.length ? await soft(alpaca(deps, a, `${DATA}/v2/stocks/trades/latest?symbols=${encodeURIComponent(rows.map(r => r.ticker.replace("-", ".")).join(","))}`)) : {};
  for (const r of rows) r.last = num(q && q.trades && q.trades[r.ticker.replace("-", ".")] && q.trades[r.ticker.replace("-", ".")].p);
  return { rows, as_of: s.as_of, at: s.at, market_ok: s.market_ok, priced: s.priced, universe: s.universe, stale: !(s.as_of >= lastClosed(deps.now())), quotes_ok: !!q };
}

// ---------- מה היה אילו (replay_build.py): תוצאות מוכנות מהדלי הפרטי, קובץ לכל יום התחלה ----------
export async function replay(deps, start) {
  if (!deps.r2) return json(503, { error: "הדלי של ההיסטוריה עוד לא מחובר" });
  const f = await deps.r2.get("replay/latest.json"), m = f && await f.json();
  if (!m || !m.days || !m.days.length) return json(503, { error: "ההדמיה עוד לא חושבה" });
  if (start === null) return json(200, { day: m.day, days: m.days, stale: m.day < lastClosed(deps.now(), 20) });
  const d = m.days.find(x => x >= start);                 // סוף שבוע או חג: יום המסחר הבא
  if (day(start) !== start || start < addDays(m.days[0], -7) || !d) return json(400, { error: `אפשר לבחור מ-${m.days[0]} עד ${m.day}` });
  const o = await deps.r2.get(`${m.prefix}${d}.json`);
  return o ? { ...json(200, {}), body: o.body } : json(502, { error: "התוצאה לא נמצאה. נסה שוב בעוד דקה." });      // בלי לפענח: עד 400KB, ומגבלת העיבוד קטנה
}

// ---------- כניסה ומכשירים ----------
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
export const sha = async s => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const cookie = (h, name) => { for (const p of String(h || "").split(";")) { const [k, ...v] = p.trim().split("="); if (k === name) return v.join("="); } return ""; };
function deviceName(ua) {
  const os = /iPhone|iPad/.exec(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : "מכשיר";
  const br = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung" : /Firefox/.test(ua) ? "Firefox" : /Chrome|CriOS/.test(ua) ? "Chrome" : /Safari/.test(ua) ? "Safari" : "";
  return (os + " " + br).trim();
}
// same-origin ולא no-referrer: עם no-referrer הדפדפן שולח "Origin: null" בטופס, ובדיקת ה-origin חוסמת גם את הדף שלנו
const BASE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000", "X-Robots-Tag": "noindex" };
const json = (status, body) => ({ status, headers: { ...BASE, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body) });
const html = (status, body, nonce) => ({ status, body, headers: { ...BASE, "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": `default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` } });
// דף ריק בלי הסבר, כמו blank_page ב-app.py: מי שלא מאושר לא לומד כלום על המסך
export const blankPage = (status, extra) => { const r = html(status, "<!doctype html><title></title>"); return { ...r, headers: { ...r.headers, ...extra } }; };

// בקשות מהמחשב (app.py) חתומות בטוקן של הבוט, שידוע רק למחשב ול-Cloudflare. מחזיר את התוכן, או null אם החתימה שגויה.
// הן POST ל-"/?t=...", כי חומת האש מעבירה בלי עוגייה רק "/?t=".
export async function verifySigned(deps, body, message) {
  let m; try { m = JSON.parse(body); } catch { return null; }
  const secret = deps.cfg.TELEGRAM_BOT_TOKEN;
  if (!secret || !m || !/^[0-9a-f]{64}$/.test(m.sig) || !Number.isInteger(m.at) || Math.abs(deps.now() - m.at) > SIGN_MINUTES * 6e4) return null;
  const enc = new TextEncoder(), k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(m.sig.match(/../g), x => parseInt(x, 16));
  return await crypto.subtle.verify("HMAC", k, sig, enc.encode(message(m))) ? m : null;
}
// used = 2: קישור מהבוט. IGNORE: שליחה חוזרת של אותה בקשה לא מחזירה קישור ישן לתוקף
export async function saveLink(deps, hash) {
  await deps.db.prepare("INSERT OR IGNORE INTO links (id, created, used) VALUES (?, ?, 2)").bind(hash, deps.now()).run();
  await deps.db.prepare("DELETE FROM links WHERE id NOT IN (SELECT id FROM links ORDER BY created DESC LIMIT ?)").bind(LINKS_KEEP).run();
}
// קישור חדש שהמחשב יצר (view_link ב-app.py). מגיע לכאן רק הגיבוב שלו
async function registerLink(req, deps) {
  const m = await verifySigned(deps, req.body, m => `gd-view-link|${m.at}|${m.hash}`);
  if (!m || !/^[0-9a-f]{64}$/.test(m.hash)) return false;
  await saveLink(deps, m.hash);
  return true;
}

// req: {method, host, path, query, cookie, origin, ua, ip, body}
export async function handle(req, deps, page) {
  if (req.host !== HOST && req.host !== MAIN) return { status: 404, headers: BASE, body: "" };
  if (req.secure === false) return blankPage(403);      // רק HTTPS, כמו guard ב-app.py
  const { db } = deps, now = deps.now(), cfg = deps.cfg, q = new URLSearchParams(req.query);
  const post = req.method === "POST";
  if (!post && req.method !== "GET") return json(405, { error: "method" });
  const fail = async () => { await db.prepare("INSERT INTO failures (ip, at) VALUES (?, ?)").bind(req.ip, now).run(); return blankPage(401); };
  const locked = async () => {
    await db.prepare("DELETE FROM failures WHERE at < ?").bind(now - FAIL_MINUTES * 6e4).run();
    return (await db.prepare("SELECT COUNT(*) AS n FROM failures WHERE ip = ?").bind(req.ip).first()).n >= FAIL_LIMIT;
  };
  if (post && req.host === HOST && req.path === "/" && q.get("t") === "link") {
    if (await registerLink(req, deps)) return json(200, { ok: true });
    return await locked() ? blankPage(429) : fail();
  }
  if (post && req.path === "/" && q.get("t") === "bot") return await locked() ? blankPage(429) : fail();      // חתום כבר טופל ב-bot.js
  if (post && req.origin !== `https://${req.host}`) return json(403, { error: "origin" });

  let dev = null; const c = cookie(req.cookie, COOKIE);
  if (/^[0-9a-f]{64}$/.test(c)) {
    dev = await db.prepare("SELECT id, last_seen FROM devices WHERE id = ?").bind(await sha(c)).first();
    if (dev && now - dev.last_seen > 36e5) await db.prepare("UPDATE devices SET last_seen = ?, ip = ? WHERE id = ?").bind(now, req.ip, dev.id).run();
  }

  // אותם כללים כמו guard ב-app.py: הקישור האחרון מאשר, קישור ישן מסיר את המכשיר, וניחושים נחסמים
  if (q.has("t") && !post) {
    if (await locked()) return blankPage(429);
    const h = await sha(q.get("t")), home = { status: 302, body: "", headers: { ...BASE, Location: "/" } };
    const last = await db.prepare("SELECT id FROM links WHERE used = 2 ORDER BY created DESC LIMIT 1").bind().first();
    if (last && last.id === h) {
      if (dev) return home;
      const id = random();
      await db.prepare("INSERT INTO devices (id, name, ip, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)").bind(await sha(id), deviceName(req.ua), req.ip, now, now).run();
      return { ...home, headers: { ...home.headers, "Set-Cookie": `${COOKIE}=${id}; Path=/; Max-Age=${DEVICE_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax` } };
    }
    if (await db.prepare("SELECT id FROM links WHERE id = ?").bind(h).first()) {
      if (dev) await db.prepare("DELETE FROM devices WHERE id = ?").bind(dev.id).run();
      return blankPage(401, { "Set-Cookie": `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` });
    }
    return fail();
  }

  if (!dev) return blankPage(401);

  if (req.path === "/" && !post) { const nonce = random(); return html(200, page.replaceAll("__NONCE__", nonce), nonce); }
  if (req.path === "/api/view" && !post) {
    const accts = accounts(cfg);
    if (!accts.length) return json(503, { error: "מפתחות אלפקה עוד לא הוזנו ב-Cloudflare" });
    try { return json(200, { ...await view(deps, accts, q.get("acct")), trading: await deps.trade.getState(deps, "trade") === "cloud" }); } catch (e) { return json(200, await viewFailed(deps, accts, q.get("acct"), e.message)); }
  }
  if (req.path === "/api/compare" && !post) {
    const accts = accounts(cfg), id = q.get("acct"), since = q.get("since");
    if (!accts.length) return json(503, { error: "מפתחות אלפקה עוד לא הוזנו ב-Cloudflare" });
    try {
      if (since !== null) {
        if (day(since) !== since || !Number.isFinite(toMs(since)) || since < addDays(israelToday(now), -400)) return json(400, { error: "since" });
        return json(200, { rows: await compareFunds(deps, accts[0], since) });
      }
      const a = accts.find(x => x.id === id);
      return a ? json(200, await compareAccount(deps, a)) : json(404, { error: "לא נמצא" });
    } catch (e) { return json(502, { error: e.message }); }
  }
  if (req.path === "/api/watchlist" && !post) {
    const accts = accounts(cfg);
    if (!accts.length) return json(503, { error: "מפתחות אלפקה עוד לא הוזנו ב-Cloudflare" });
    try { return json(200, await watchlist(deps, accts[0])); } catch (e) { return json(502, { error: e.message }); }
  }
  if (req.path === "/api/swing" && !post) {
    const accts = accounts(cfg);
    if (!accts.length) return json(503, { error: "מפתחות אלפקה עוד לא הוזנו ב-Cloudflare" });
    try { return json(200, await swingSignals(deps, accts[0])); } catch (e) { return json(502, { error: e.message }); }
  }
  if (req.path === "/api/replay" && !post) return replay(deps, q.get("start"));
  // תצוגת התוכנית. כל מה ששולח הוראות הוא POST ל-/api/trade/, אחרי בדיקת המכשיר והמקור למעלה
  if (req.path === "/api/plan" && !post) return json(200, await deps.trade.planFor(deps, q.get("acct")));
  if (req.path.startsWith("/api/trade/") && post) {
    if (await deps.trade.getState(deps, "trade") !== "cloud") return json(403, { error: "המסחר מהענן כבוי" });
    const r = await deps.trade.tradeApi(deps, req, q); return json(r.status, r.body);
  }
  if (req.path === "/api/devices" && !post) {
    const { results } = await db.prepare("SELECT id, name, first_seen, last_seen FROM devices ORDER BY last_seen DESC").all();
    return json(200, { rows: results.map(r => ({ id: r.id.slice(0, 16), name: r.name, first_seen: r.first_seen, last_seen: r.last_seen, current: r.id === dev.id })) });
  }
  if (req.path === "/api/devices/remove" && post) {
    let id = ""; try { id = String(JSON.parse(req.body).id); } catch { /* נדחה למטה */ }
    if (!/^[0-9a-f]{16}$/.test(id)) return json(400, { error: "id" });
    await db.prepare("DELETE FROM devices WHERE substr(id, 1, 16) = ?").bind(id).run();
    return json(200, { ok: true });
  }
  return json(404, { error: "לא נמצא" });
}
