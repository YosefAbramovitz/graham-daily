"""
שינויי דירוג אנליסטים, מ-Yahoo Finance דרך yfinance (חינם, לא רשמי).

  * הורדת דירוג: Action == "down".
  * הזדמנות: העלאת דירוג ("up"), או תחילת סיקור ("init") בדירוג קנייה.
  * שינוי יעד מחיר בלי שינוי דירוג לא נספר.

זה לא כלל שנבדק לאחור. מכאן יוצאות רק בקשות לאישור.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Dict, Iterable, List, Optional, Set

import swing

SOURCE = "Yahoo Finance"
BUY_GRADES = {"buy", "strong buy", "outperform", "market outperform", "sector outperform",
              "overweight", "positive", "accumulate", "add", "top pick", "conviction buy"}
LOOKBACK = 4        # ימים אחורה (ימי לוח) - Yahoo מוסיף לפעמים באיחור; כפילויות מסוננות
MAX_LOOKBACK = 14   # מחשב שהיה כבוי


def fetch(symbol: str) -> List[dict]:
    """כל שינויי הדירוג של מניה. זורק חריגה אם המשיכה נכשלה."""
    import yfinance as yf
    df = yf.Ticker(symbol.replace(".", "-")).upgrades_downgrades
    if df is None or not len(df):
        return []
    out = []
    for ts, r in df.iterrows():
        target = r.get("currentPriceTarget")
        out.append({"day": str(ts)[:10], "firm": str(r.get("Firm") or ""),
                    "from": str(r.get("FromGrade") or ""), "to": str(r.get("ToGrade") or ""),
                    "action": str(r.get("Action") or "").lower(),
                    "target": float(target) if target and target > 0 else None})
    return out


def kind(row: dict) -> Optional[str]:
    """"down", "up" או None."""
    if row["action"] == "down":
        return "down"
    if row["action"] == "up" or (row["action"] == "init" and row["to"].lower() in BUY_GRADES):
        return "up"
    return None


def key(symbol: str, row: dict) -> str:
    return "|".join((row["day"], symbol, row["firm"], row["action"], row["to"]))


def since(today: date, state: dict) -> date:
    """מאיזה תאריך בודקים. בפעם הראשונה: רק מיום המסחר הקודם, בלי להציף בישנות."""
    if not state.get("start"):
        d = today - timedelta(days=1)
        while not swing.is_trading_day(d):
            d -= timedelta(days=1)
        return d
    start = date.fromisoformat(state["start"])
    last = date.fromisoformat(state.get("day") or state["start"])
    d = min(last, today - timedelta(days=LOOKBACK))
    return max(d, start, today - timedelta(days=MAX_LOOKBACK))


def fresh(symbol: str, rows: Iterable[dict], first: date, seen: Set[str]) -> List[dict]:
    """שינויים רלוונטיים מ-first ואילך שעוד לא טופלו."""
    return [dict(r, kind=kind(r), key=key(symbol, r)) for r in rows
            if kind(r) and r["day"] >= first.isoformat() and key(symbol, r) not in seen]


def describe(events: List[dict]) -> str:
    """שורה לכל שינוי, לטקסט של הבקשה."""
    lines = []
    for e in sorted(events, key=lambda x: x["day"], reverse=True):
        what = "הורדה" if e["kind"] == "down" else ("תחילת סיקור" if e["action"] == "init" else "העלאה")
        grade = f"{e['from']} → {e['to']}" if e["from"] and e["from"] != e["to"] else e["to"]
        target = f", יעד ${e['target']:,.0f}" if e["target"] else ""
        lines.append(f"• {what}: {e['firm']}: \u2066{grade}\u2069{target} ({e['day']})")
    return "\n".join(lines)


def requests_for(held: Dict[str, Set[str]], candidates: Dict[str, Set[str]],
                 events: Dict[str, List[dict]]) -> tuple:
    """(בקשות, הערות). בקשה: (side, account, symbol, events).

    מוחזקת שהורדה -> בקשת מכירה. מועמדת שלא מוחזקת ושודרגה -> בקשת קנייה,
    אלא אם באותה בדיקה הייתה לה גם הורדה.
    """
    out, notes = [], []
    for acct, syms in held.items():
        for s in sorted(syms):
            if any(e["kind"] == "down" for e in events.get(s, [])):
                out.append(("sell", acct, s, events[s]))
    mixed = set()
    for acct, syms in candidates.items():
        for s in sorted(syms - held.get(acct, set())):
            ev = events.get(s, [])
            if not any(e["kind"] == "up" for e in ev):
                continue
            if any(e["kind"] == "down" for e in ev):
                mixed.add(s)
            else:
                out.append(("buy", acct, s, ev))
    notes += [f"{s}: גם העלאה וגם הורדה - לא הצעתי קנייה" for s in sorted(mixed)]
    return out, notes
