"""הסריקות היומיות שרצות ב-GitHub Actions במקום במחשב (cloud_scan.yml).

  * swing_scan.json: אותות הסווינג אחרי הסגירה, ו-20 מניות המומנטום של החודש.
  * ratings_recent.json: שינויי דירוג אנליסטים מהימים האחרונים, לכל ה-S&P 1500.

אותן פונקציות בדיוק כמו במסך המסחר (app.py). אין כאן שום קריאה שנוגעת לחשבון או להוראות:
רק נרות מאלפקה ודירוגים מ-Yahoo. הקבצים ציבוריים, ולכן אין בהם שום פרט על התיק.

    python swing_scan.py swing
    python swing_scan.py ratings
"""
from __future__ import annotations

import json
import math
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import app
import momentum
import ratings

HERE = Path(__file__).resolve().parent
SWING_FILE, RATINGS_FILE = HERE / "swing_scan.json", HERE / "ratings_recent.json"
MIN_PRICED = 0.90           # פחות מזה מהמניות עם נרות = תקלת נתונים, לא מפרסמים
RATINGS_EVERY_H = 6


def _read(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _momentum() -> dict:
    try:
        mom = app.momentum_ranking()
    except Exception as exc:  # noqa: BLE001 - מומנטום שנכשל לא מפיל את הסווינג
        mom = {"error": type(exc).__name__}
    rows = [{k: r.get(k) for k in ("ticker", "rank", "ret")} for r in mom.get("rows") or []]
    return {"asof": mom.get("asof"), "ref": mom.get("ref"), "error": mom.get("error"),
            "tickers": [r["ticker"] for r in rows], "rows": rows}


def scan_swing() -> int:
    day = app.last_closed_day()
    old = _read(SWING_FILE)
    if old.get("day") == day.isoformat():
        # ביום הראשון של חודש דירוג המומנטום מתחלף גם בלי סריקה חדשה
        if (old.get("momentum") or {}).get("asof") != momentum.signal_days(app.ny_day())[1].isoformat():
            old["momentum"] = _momentum()
            _write(SWING_FILE, old)
            print(f"דירוג המומנטום עודכן ל-{old['momentum'].get('asof')}")
        else:
            print(f"הסריקה של {day} כבר קיימת")
        return 0
    app._swing_run(day)
    res = app._swing["data"]
    if app._swing["error"] or not res:
        print(app._swing["error"] or "אין תוצאה")
        return 1
    if res.get("as_of") != day.isoformat() or res["priced"] < MIN_PRICED * res["universe"]:
        print(f"נתונים חלקיים: עד {res.get('as_of')}, {res['priced']} מתוך {res['universe']} מניות. לא נשמר.")
        return 1
    out = {k: res[k] for k in ("as_of", "market_ok", "universe", "priced", "day")}
    out["rows"] = [{k: None if isinstance(v, float) and not math.isfinite(v) else v for k, v in r.items()}
                   for r in res["rows"]]          # NaN אינו JSON תקין בדפדפן
    out.update(at=_now(), momentum=_momentum())
    _write(SWING_FILE, out)
    print(f"{day}: {len(res['rows'])} אותות, {res['priced']} מתוך {res['universe']} מניות")
    return 0


def _reset_yahoo() -> None:
    """שוכח את אסימון הכניסה של yfinance. אחרי כמה מאות בקשות Yahoo מתחיל לדחות אותו (Invalid Crumb)."""
    try:
        from yfinance.data import YfData
        d = YfData()
        d._crumb = d._cookie = None
    except Exception:  # noqa: BLE001 - מבנה פנימי של הספרייה; בלי איפוס פשוט ננסה שוב
        pass


def scan_ratings(pause: float = 0.2) -> int:
    prev = _read(RATINGS_FILE)
    old = prev.get("at") if "empty" in prev else None      # קובץ בלי empty נכתב לפני הבדיקה של תשובות ריקות
    if old and datetime.now(timezone.utc) - datetime.fromisoformat(old.replace("Z", "+00:00")) < timedelta(hours=RATINGS_EVERY_H):
        print(f"הדירוגים נבדקו ב-{old}")
        return 0
    first = date.today() - timedelta(days=ratings.LOOKBACK)
    syms, events, failed, empty = app._swing_universe(), {}, 0, 0
    for i, s in enumerate(syms):
        try:
            rows = ratings.fetch(s)
            if not rows:                # yfinance בולע שגיאות ומחזיר ריק. לנסות פעם אחת עם כניסה חדשה ל-Yahoo
                _reset_yahoo()
                rows = ratings.fetch(s)
                empty += not rows
            ev = ratings.fresh(s, rows, first, set())
        except Exception:  # noqa: BLE001
            failed += 1
            if i >= 50 and failed > 0.5 * (i + 1):      # Yahoo חוסם: אין טעם להמשיך
                break
            continue
        if ev:
            events[app._alp(s)] = [{k: e[k] for k in ("day", "firm", "from", "to", "action", "target", "kind")} for e in ev]
        time.sleep(pause)
    if not syms or failed + empty > 0.2 * len(syms):
        print(f"{failed} מתוך {len(syms)} מניות נכשלו ו-{empty} חזרו ריקות. לא נשמר.")
        return 1
    _write(RATINGS_FILE, {"at": _now(), "since": first.isoformat(), "checked": len(syms) - failed,
                          "failed": failed, "empty": empty, "events": events})
    print(f"נבדקו {len(syms) - failed} מניות, שינויים ב-{len(events)}")
    return 0


def main() -> int:
    what = sys.argv[1] if len(sys.argv) > 1 else ""
    if what == "ratings":
        return scan_ratings()
    if what == "swing":
        # המפתח משמש רק למחירים, שזהים בכל החשבונות: אם אחד נדחה, עוברים לבא
        for acct in ("main", "swing", "graham", "momentum"):
            if not app.acct_keys(acct):
                continue
            with app.using(acct):
                ok, data = app.api("GET", f"{app.DATA_BASE}/v2/stocks/trades/latest", params={"symbols": "SPY"})
                if ok:
                    return scan_swing()
            print(f"אלפקה דחתה את המפתח של {acct} ששמור ב-GitHub: {str(data.get('error'))[:60]}")
        print("אין ב-GitHub מפתח תקין של אלפקה")
        return 1
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
