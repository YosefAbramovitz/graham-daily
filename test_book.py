"""תוכנית הספר (book.py) ושילובה במסך (app.py)."""
import numpy as np
import pandas as pd

import book


def _frames():
    idx = pd.bdate_range("2024-01-01", periods=320)
    n = len(idx)
    spy = pd.Series(np.linspace(100, 130, n), index=idx)          # עולה לאט
    a = np.linspace(50, 100, n)                                   # עולה מהר (חזקה מ-SPY)
    a[-6:-1] = a[-7] * np.array([0.97, 0.95, 0.93, 0.92, 0.93])   # תיקון מתחת לממוצע 20
    a[-1] = a[-7] * 1.02                                          # וחזרה מעליו
    C = pd.DataFrame({"SPY": spy, "AAA": a, "BBB": np.linspace(100, 60, n)}, index=idx)
    H, L = C * 1.01, C * 0.99
    V = pd.DataFrame(1e6, index=idx, columns=C.columns)
    return C, H, L, V


def test_scan_signal_and_stop():
    C, H, L, V = _frames()
    r = book.scan(C, H, L, V)
    assert r["market_ok"] is True
    assert [x["ticker"] for x in r["rows"]] == ["AAA"]            # BBB במגמת ירידה
    row = r["rows"][0]
    assert row["stop"] == round(L["AAA"].iloc[-20:].min() * 0.995, 2)
    assert 0 < row["stop"] < row["close"]
    assert set(r["low20"]) == {"AAA", "BBB"}


def test_plan_five_percent_and_limits():
    rows = [{"ticker": "AAA", "close": 50.0, "stop": 45.0, "rank": 1},
            {"ticker": "BBB", "close": 100.0, "stop": 90.0, "rank": 2},
            {"ticker": "CCC", "close": 20.0, "stop": 19.0, "rank": 3}]
    p = book.plan(rows, 10_000, 10_000, {"AAA": 50.0, "BBB": 130.0, "CCC": 20.0}, ["CCC"], 0)
    assert [x["ticker"] for x in p] == ["AAA"]                    # BBB קפצה 30%, CCC תפוסה
    assert p[0]["qty"] == 10 and p[0]["stop"] == 45.0             # 5% = 500$ / 50$
    assert book.plan(rows, 10_000, 10_000, {"AAA": 50.0}, [], 20) == []   # 20 פוזיציות
    assert book.plan(rows, 10_000, 10_000, {"AAA": 44.0}, [], 0) == []    # מתחת לסטופ
    o = book.order(p[0], "book-AAA-1")
    assert o["order_class"] == "oto" and o["stop_loss"]["stop_price"] == "45.00"
    assert book.is_book_order({"client_order_id": "book-AAA-1"})


def test_trail_only_up():
    stops = {"AAA": {"id": "1", "stop": 45.0}, "BBB": {"id": "2", "stop": 80.0},
             "CCC": {"id": "3", "stop": 10.0}}
    t = book.trail(stops, {"AAA": 47.5, "BBB": 79.0})
    assert t == [{"ticker": "AAA", "id": "1", "old": 45.0, "new": 47.5}]


def test_app_book_account_guard_and_stops():
    import os
    import app
    for k in ("ALPACA_BOOK_KEY_ID", "ALPACA_BOOK_SECRET_KEY"):
        os.environ.pop(k, None)
    app.load_env = lambda *a, **k: None
    os.environ["ALPACA_SWING_KEY_ID"] = os.environ["ALPACA_SWING_SECRET_KEY"] = "x"
    with app.using("swing"):
        assert "ALPACA_BOOK" in app._wrong_acct("book")           # אין חשבון: לעולם לא בחשבון אחר
    os.environ["ALPACA_BOOK_KEY_ID"] = os.environ["ALPACA_BOOK_SECRET_KEY"] = "y"
    try:
        with app.using("swing"):
            assert "בבורר" in app._wrong_acct("book")
        with app.using("book"):
            assert app._wrong_acct("book") is None
        orders = [{"symbol": "AAA", "side": "buy", "type": "market", "status": "filled",
                   "legs": [{"symbol": "AAA", "side": "sell", "type": "stop", "stop_price": "45.1",
                             "status": "new", "id": "s1"}]},
                  {"symbol": "BBB", "side": "sell", "type": "stop", "stop_price": "80",
                   "status": "accepted", "id": "s2"},
                  {"symbol": "CCC", "side": "sell", "type": "limit", "limit_price": "9", "status": "new", "id": "x"}]
        assert app.book_stops(orders) == {"AAA": {"id": "s1", "stop": 45.1}, "BBB": {"id": "s2", "stop": 80.0}}
    finally:
        for k in ("ALPACA_BOOK_KEY_ID", "ALPACA_BOOK_SECRET_KEY", "ALPACA_SWING_KEY_ID", "ALPACA_SWING_SECRET_KEY"):
            os.environ.pop(k, None)
