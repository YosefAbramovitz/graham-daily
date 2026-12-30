"""swing_scan.py: לא מפרסם נתונים חלקיים, לא סורק פעמיים, ולא כותב NaN. בלי רשת."""
import json
import tempfile
from datetime import date
from pathlib import Path

import app
import ratings
import swing_scan as ss

DAY = date(2026, 12, 29)


def _scan(result):
    calls, keep = [], (app.last_closed_day, app._swing_run, app.momentum_ranking, ss.SWING_FILE, dict(app._swing))
    ss.SWING_FILE = Path(tempfile.mkdtemp()) / "s.json"
    app.last_closed_day = lambda: DAY
    app._swing_run = lambda d: (calls.append(d), app._swing.update(data=result, error=None))
    app.momentum_ranking = lambda: {"asof": ss.momentum.signal_days(app.ny_day())[1].isoformat(), "rows": [{"ticker": "NVDA", "rank": 1, "ret": 0.5}]}
    try:
        codes = [ss.scan_swing(), ss.scan_swing()]
        text = ss.SWING_FILE.read_text(encoding="utf-8") if ss.SWING_FILE.exists() else None
        return codes, len(calls), text
    finally:
        app.last_closed_day, app._swing_run, app.momentum_ranking, ss.SWING_FILE = keep[:4]
        app._swing.update(keep[4])


def _res(**kw):
    return {"as_of": "2026-12-29", "market_ok": True, "universe": 100, "priced": 101, "day": "2026-12-29",
            "rows": [{"ticker": "AAA", "mom": float("nan"), "quality": 3}], "book": {"x": 1}, **kw}


def test_scan_written_once():
    codes, calls, text = _scan(_res())
    assert codes == [0, 0] and calls == 1 and "NaN" not in text
    d = json.loads(text)
    assert d["rows"][0]["mom"] is None and d["momentum"]["tickers"] == ["NVDA"] and "book" not in d


def test_partial_data_not_published():
    assert _scan(_res(priced=50))[::2] == ([1, 1], None)
    assert _scan(_res(as_of="2026-12-28"))[::2] == ([1, 1], None)


def test_ratings():
    keep = (app._swing_universe, ratings.fetch, ss.RATINGS_FILE)
    ss.RATINGS_FILE = Path(tempfile.mkdtemp()) / "r.json"
    app._swing_universe = lambda: ["BRK-B", "XYZ"]
    ss._reset_yahoo = lambda: None
    quiet = {"day": "2020-01-01", "firm": "F", "from": "", "to": "Buy", "action": "main", "target": None}
    row = {"day": date.today().isoformat(), "firm": "F", "from": "Buy", "to": "Hold", "action": "down", "target": None}
    try:
        ratings.fetch = lambda s: 1 / 0
        assert ss.scan_ratings(0) == 1 and not ss.RATINGS_FILE.exists()
        ratings.fetch = lambda s: []                 # תשובות ריקות = Yahoo חסם, לא "אין שינויים"
        assert ss.scan_ratings(0) == 1 and not ss.RATINGS_FILE.exists()
        ratings.fetch = lambda s: [row] if s == "BRK-B" else [quiet]
        assert ss.scan_ratings(0) == 0
        d = json.loads(ss.RATINGS_FILE.read_text(encoding="utf-8"))
        assert list(d["events"]) == ["BRK.B"] and d["events"]["BRK.B"][0]["kind"] == "down" and d["checked"] == 2
        ratings.fetch = lambda s: 1 / 0
        assert ss.scan_ratings(0) == 0          # נבדק לפני פחות משש שעות
    finally:
        app._swing_universe, ratings.fetch, ss.RATINGS_FILE = keep


def test_rejected_key_falls_to_the_next():
    real = app.acct_keys, app.api, ss.scan_swing, ss.sys.argv
    used, good = [], {"graham"}
    app.acct_keys = lambda a: None if a == "main" else ("k", "s")
    app.api = lambda *a, **k: (used.append(app.current_acct()) or app.current_acct() in good, {"error": "401"})
    ss.scan_swing, ss.sys.argv = (lambda: 0), ["x", "swing"]
    try:
        assert ss.main() == 0 and used == ["swing", "graham"]
        good.clear()
        assert ss.main() == 1
    finally:
        app.acct_keys, app.api, ss.scan_swing, ss.sys.argv = real


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok  ", name)
    print("\n0 failures")
