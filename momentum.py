"""
אסטרטגיית מומנטום, בלי רשת כדי שאפשר לבדוק. חשבון paper משלה.

הכלל: 20 מניות ה-S&P 500 עם התשואה הגבוהה ביותר בשלושה חודשים, במשקל שווה,
איזון ביום המסחר הראשון של כל חודש.

  * הדירוג: סגירת יום המסחר האחרון של החודש הקודם מול סגירת סוף החודש שלושה
    חודשים לפניו. הוא לא משתנה במהלך החודש, גם אם האישור מתעכב.
  * איזון: מי שיצאה מה-20 נמכרת כולה; מי שנשארה מוקטנת או מוגדלת ל-1/20 מהתיק;
    חדשות נקנות ב-1/20. שברי מניה, פקודות market ליום. בלי יעד ובלי סטופ.
  * היקום הוא הרכב ה-S&P 500 של היום.
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Dict, Iterable, List, Optional

import swing

TOP_N = 20
MONTHS = 3
MIN_TRADE = 1.0         # המינימום של אלפקה לפקודה בדולרים
DRIFT = 0.02            # הפרש קטן מ-2% מגודל הפוזיציה לא שווה פקודה
MIN_COVERAGE = 0.90     # פחות מזה מהמניות עם נרות = תקלת נתונים, לא מדרגים
ORDER_PREFIX = "mom-"


def _last_trading_day_before(d: date) -> date:
    d -= timedelta(days=1)
    while not swing.is_trading_day(d):
        d -= timedelta(days=1)
    return d


def signal_days(today: date) -> tuple:
    """(יום הייחוס, יום האות): סוף החודש לפני שלושה חודשים, וסוף החודש הקודם."""
    first = today.replace(day=1)
    asof = _last_trading_day_before(first)
    y, m = first.year, first.month - MONTHS
    if m < 1:
        y, m = y - 1, m + 12
    return _last_trading_day_before(date(y, m, 1)), asof


def rank(bars: Dict[str, list], ref: date, asof: date, top: int = TOP_N) -> List[dict]:
    """bars: סימול -> נרות אלפקה. רק מניה עם סגירה בדיוק ביום הייחוס וביום האות."""
    a, b = ref.isoformat(), asof.isoformat()
    out = []
    for sym, rows in bars.items():
        closes = {str(x.get("t", ""))[:10]: x.get("c") for x in rows}
        p0, p1 = closes.get(a), closes.get(b)
        if not p0 or not p1:
            continue
        out.append({"ticker": sym, "ret": float(p1) / float(p0) - 1, "close": float(p1)})
    out.sort(key=lambda r: (-r["ret"], r["ticker"]))
    return [dict(r, rank=i + 1) for i, r in enumerate(out[:top])]


def plan(top: List[dict], positions: Dict[str, dict], equity: float, cash: float,
         prices: Dict[str, float], busy: Iterable[str] = ()) -> List[dict]:
    """רשימת האיזון: מכירות קודם ואז קניות.

    positions: סימול -> {"qty", "price"}. busy: סימולים עם פקודה פתוחה (מדלגים).
    שורה: side, ticker, qty, value, price, rank, ret, close_all.
    """
    busy = {s.upper() for s in busy}
    picks = {r["ticker"]: r for r in top}
    slot = equity / TOP_N if equity > 0 else 0.0
    sells, buys = [], []
    least = max(MIN_TRADE, DRIFT * slot)
    for sym, p in sorted(positions.items()):
        if sym in busy:
            continue
        qty = float(p["qty"])
        px = prices.get(sym) or p.get("price") or 0.0
        if qty <= 0 or px <= 0:
            continue
        r = picks.get(sym)
        if not r:
            sells.append(_row("sell", sym, qty, qty * px, px, None, close_all=True))
        elif qty * px - slot >= least:
            part = math.floor((qty * px - slot) / px * 1e6) / 1e6
            sells.append(_row("sell", sym, part, part * px, px, r))
    for r in top:
        sym = r["ticker"]
        px = prices.get(sym)
        if sym in busy or not px or px <= 0:
            continue
        held = float((positions.get(sym) or {}).get("qty") or 0)
        need = math.floor((slot - held * px) * 100) / 100
        if need >= least:
            buys.append(_row("buy", sym, round(need / px, 4), need, px, r))
    # בלי מינוף: הקניות לא עוברות את המזומן ועוד מה שהמכירות אמורות להכניס
    return sells + fit_cash(buys, max(0.0, cash) + sum(s["value"] for s in sells))


def _row(side, sym, qty, value, price, r, close_all=False) -> dict:
    return {"side": side, "ticker": sym, "qty": qty, "value": round(value, 2),
            "price": round(price, 2), "rank": r and r.get("rank"), "ret": r and r.get("ret"),
            "close_all": close_all}


def fit_cash(buys: List[dict], cash: float) -> List[dict]:
    """מקטין את כל הקניות באותו יחס כך שסכומן לא עובר את המזומן."""
    total = sum(b["value"] for b in buys)
    if total <= cash:
        return buys
    k = max(0.0, cash) / total
    out = []
    for b in buys:
        v = math.floor(b["value"] * k * 100) / 100
        if v >= MIN_TRADE:
            out.append(dict(b, value=v, qty=round(v / b["price"], 4)))
    return out


def order_body(p: dict, client_id: str) -> dict:
    """market ליום: קנייה בסכום דולרי, מכירה בכמות."""
    body = {"symbol": p["ticker"], "side": p["side"], "type": "market",
            "time_in_force": "day", "client_order_id": client_id}
    if p["side"] == "buy":
        body["notional"] = f"{p['value']:.2f}"
    else:
        body["qty"] = str(p["qty"])
    return body


def whole_share_body(p: dict, client_id: str) -> Optional[dict]:
    """למניה שאלפקה לא מוכרת בה שברים: מניות שלמות בלבד. None אם אין אף מניה שלמה."""
    n = int(float(p["value"]) // p["price"]) if p["side"] == "buy" else int(float(p["qty"]))
    if n < 1:
        return None
    return {"symbol": p["ticker"], "side": p["side"], "type": "market",
            "time_in_force": "day", "qty": str(n), "client_order_id": client_id}


def auto_offer(today: date, state: dict, has_positions: bool) -> bool:
    """האם לשלוח היום את רשימת האיזון לטלגרם מעצמה.

    פעם אחת בחודש. תיק ריק מתחיל רק בתחילת חודש; תיק מושקע שפספס את היום
    הראשון (המחשב היה כבוי) מקבל את הרשימה ביום הבא.
    """
    month = today.isoformat()[:7]
    if month in (state.get("momentum_done"), state.get("momentum_offered")):
        return False
    return has_positions or today.day <= 7
