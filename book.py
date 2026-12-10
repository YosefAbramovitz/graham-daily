"""
תוכנית הספר "הקוד הטכני" (זיו סגל) - ניסוי בחשבון נייר משלו. מה שהמסך מחשב זהה למה
שנבדק ב-book_sim.py.

הכלל (הגרסה שנבחרה לפי שארפ 2016-2020 מתוך 36):
  * שוק: SPY מעל ממוצע 200. בלי זה אין כניסות חדשות.
  * מגמה ראשית עולה: סגירה מעל ממוצע 200, ממוצע 50 מעל ממוצע 200, וממוצע 50 עלה ב-5 ימים.
  * חוזק יחסי: תשואת 6 חודשים גבוהה מזו של SPY.
  * תיקון: השפל נגע בממוצע 20 (או ירד מתחתיו) באחד מ-5 הימים האחרונים.
  * אות: סגירה מעל ממוצע 20 היום, אחרי סגירה מתחתיו אתמול.
  * נזילות: מחיר 10$ לפחות, מחזור דולרי ממוצע 20 יום 20 מיליון לפחות.
  * סטופ: 0.5% מתחת לשפל של 20 הימים האחרונים. כל יום הוא עולה לשפל החדש של 20 יום,
    ולעולם לא יורד ("פקודת שימור רווח"). אין יעד ואין יציאה לפי זמן.
  * גודל: 5% מההון לפוזיציה, עד 20 פוזיציות. כשיש יותר אותות: החזקות בתשואת 6 חודשים קודם.

הבדיקה לאחור נכשלה (book_sim.py, דצמבר 2026): 2016-20 +19.6% בשנה מול SPY +16.4%, אבל
2021-25 רק +2.2% בשנה מול SPY +13.5%, וירידה מקסימלית ‎-37%. על הרכב S&P 500 ההיסטורי
(בלי הטיית שורדים): +7.2% / +0.5%. יחס סיכוי-סיכון 3:1 וכניסה בשני חלקים מהספר רק הורידו.
Yoaef ביקש לבנות אותה בכל זאת כניסוי בחשבון נייר.
"""
from __future__ import annotations

import math
from typing import Dict, Optional

try:
    import pandas as pd
except ImportError:  # pragma: no cover
    pd = None

MIN_PRICE = 10.0
MIN_DOLLAR_VOL = 20e6
LOW_N = 20               # הסטופ: שפל של 20 יום
STOP_BUFFER = 0.005      # חצי אחוז מתחת לשפל
POSITION_PCT = 0.05
MAX_POSITIONS = 20
ORDER_PREFIX = "book-"   # client_order_id של קניות תוכנית הספר

BACKTEST = {
    "is_cagr": 0.196, "oos_cagr": 0.022, "oos_maxdd": -0.367,
    "spy_is_cagr": 0.164, "spy_oos_cagr": 0.135,
    "pit_is_cagr": 0.072, "pit_oos_cagr": 0.005,
}


def stop_level(low_n: float) -> float:
    return round(low_n * (1 - STOP_BUFFER), 2)


def signals(C, H, L, V, spy_symbol: str = "SPY"):
    """(אותות, תשואת 6 חודשים, שפל 20 יום) לכל יום ולכל מניה. השוק (SPY>200) נבדק בנפרד."""
    sma = lambda x, n: x.rolling(n, min_periods=n).mean()
    s20, s50, s200 = sma(C, 20), sma(C, 50), sma(C, 200)
    dv20 = sma(C * V, 20)
    mom = C / C.shift(126) - 1
    liquid = (C >= MIN_PRICE) & (dv20 >= MIN_DOLLAR_VOL)
    trend = (C > s200) & (s50 > s200) & (s50 > s50.shift(5))
    rs = mom.gt(mom[spy_symbol], axis=0) if spy_symbol in C.columns else mom.notna()
    pull = (L <= s20).astype(float).rolling(5, min_periods=1).max() > 0
    cross = (C > s20) & (C.shift(1) <= s20.shift(1))
    sig = (liquid & trend & rs & pull & cross).fillna(False)
    low_n = L.rolling(LOW_N, min_periods=LOW_N).min()
    return sig, mom, low_n


def market_ok(spy) -> bool | None:
    m = spy > spy.rolling(200, min_periods=200).mean()
    v = m.iloc[-1] if len(m) else None
    return None if v is None or pd.isna(v) else bool(v)


def scan(C, H, L, V, spy_symbol: str = "SPY") -> dict:
    """האותות ליום האחרון, ושפל 20 יום לכל סימול (לעדכון הסטופים של פוזיציות פתוחות)."""
    if C.empty:
        return {"as_of": None, "market_ok": None, "rows": [], "low20": {}}
    sig, mom, low_n = signals(C, H, L, V, spy_symbol)
    last = C.index[-1]
    mk = market_ok(C[spy_symbol].ffill()) if spy_symbol in C.columns else None
    rows = []
    for t in C.columns:
        if t == spy_symbol or not bool(sig.at[last, t]):
            continue
        c, lo = float(C.at[last, t]), float(low_n.at[last, t])
        stop = stop_level(lo)
        if not (c > stop > 0):
            continue
        m = mom.at[last, t]
        rows.append({"ticker": t, "close": round(c, 2), "stop": stop,
                     "stop_pct": round((c - stop) / c * 100, 1),
                     "mom": None if pd.isna(m) else round(float(m), 4)})
    rows.sort(key=lambda r: -(r["mom"] if r["mom"] is not None else -9))
    for i, r in enumerate(rows, 1):
        r["rank"] = i
    lows = {t: stop_level(float(v)) for t, v in low_n.loc[last].items()
            if t != spy_symbol and not pd.isna(v)}
    return {"as_of": last.date().isoformat(), "market_ok": mk, "rows": rows, "low20": lows}


def plan(rows, equity: float, cash: float, prices: Dict[str, float], busy, open_n: int) -> list:
    """5% מההון לכל אות, עד 20 פוזיציות ועד המזומן. סטופ: שפל 20 יום מהסריקה."""
    busy = {s.upper() for s in busy}
    free = max(0, MAX_POSITIONS - open_n)
    out, left = [], max(0.0, cash)
    for r in sorted(rows, key=lambda x: x.get("rank", 9999)):
        if len(out) >= free:
            break
        sym = r["ticker"].upper()
        px = prices.get(sym)
        if sym in busy or not px or px <= 0 or abs(px / r["close"] - 1) > 0.20:
            continue
        stop = float(r["stop"])
        if not 0 < stop < px:
            continue
        qty = int(math.floor(min(equity * POSITION_PCT, left) / px))
        if qty < 1:
            continue
        left -= qty * px
        out.append({"ticker": sym, "qty": qty, "price": round(px, 2), "stop": round(stop, 2),
                    "risk": round(qty * (px - stop), 2), "value": round(qty * px, 2),
                    "pct": round(qty * px / equity * 100, 1) if equity else None})
    return out


def order(p: dict, client_id: str) -> dict:
    """קנייה בשוק עם סטופ צמוד (OTO, GTC)."""
    return {"symbol": p["ticker"], "qty": str(int(p["qty"])), "side": "buy", "type": "market",
            "time_in_force": "gtc", "order_class": "oto",
            "stop_loss": {"stop_price": f"{p['stop']:.2f}"}, "client_order_id": client_id}


def trail(stops: Dict[str, dict], low20: Dict[str, float]) -> list:
    """סטופים שצריך להעלות: {סימול: {"id", "stop"}} מול שפל 20 היום החדש. רק כלפי מעלה."""
    out = []
    for sym, o in sorted(stops.items()):
        new = low20.get(sym)
        old = o.get("stop")
        if new is None or old is None or not new > old + 0.004:
            continue
        out.append({"ticker": sym, "id": o["id"], "old": round(old, 2), "new": round(new, 2)})
    return out


def is_book_order(o: dict) -> bool:
    return str(o.get("client_order_id") or "").startswith(ORDER_PREFIX)
