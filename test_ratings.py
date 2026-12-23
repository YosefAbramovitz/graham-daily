"""דירוגי אנליסטים: מה נחשב, אילו בקשות יוצאות, ושום פקודה בלי לחיצה."""
import json
import os
import tempfile
from datetime import date
from pathlib import Path

import app
import ratings


def _row(action, to="Buy", day="2026-12-23", frm="Hold", firm="F"):
    return {"day": day, "firm": firm, "from": frm, "to": to, "action": action, "target": 50.0}


def test_what_counts():
    assert ratings.kind(_row("down")) == "down" and ratings.kind(_row("up")) == "up"
    assert ratings.kind(_row("init", "Outperform")) == "up"
    assert ratings.kind(_row("init", "Hold")) is None and ratings.kind(_row("main")) is None


def test_first_run_looks_back_one_trading_day_only():
    assert ratings.since(date(2026, 12, 28), {}) == date(2026, 12, 24)
    assert ratings.since(date(2026, 12, 23), {"start": "2026-12-01", "day": "2026-12-22"}) == date(2026, 12, 19)
    old = ratings.fresh("A", [_row("down", day="2026-12-01"), _row("down")], date(2026, 12, 22), set())
    assert [e["day"] for e in old] == ["2026-12-23"]
    assert ratings.fresh("A", [_row("down")], date(2026, 12, 22), {old[0]["key"]}) == []


def test_requests():
    down, up = {"kind": "down"}, {"kind": "up"}
    reqs, notes = ratings.requests_for(
        {"swing": {"AAA"}, "graham": {"BBB"}},
        {"swing": {"AAA", "CCC", "MIX"}, "graham": {"BBB"}},
        {"AAA": [down], "BBB": [up], "CCC": [up], "MIX": [up, down]})
    assert [r[:3] for r in reqs] == [("sell", "swing", "AAA"), ("buy", "swing", "CCC")]
    assert len(notes) == 1 and "MIX" in notes[0]


def _run(body, open_=True):
    names = ("api", "tg_call", "latest_prices", "watchlist", "momentum_ranking", "swing_state",
             "RATINGS_FILE", "ny_day", "load_env")
    orig = {k: getattr(app, k) for k in names}
    fetch, env = ratings.fetch, dict(os.environ)
    calls, orders = [], []

    def fake_api(method, url, **kw):
        if url.endswith("/v2/clock"):
            return True, {"is_open": open_}
        if method == "POST":
            orders.append(("POST", app.current_acct(), json.loads(kw["data"])["symbol"]))
            return True, {"id": "1", "status": "accepted"}
        if method == "DELETE":
            orders.append(("DELETE", app.current_acct(), url.rsplit("/", 1)[1]))
            return True, {"status": "accepted"}
        if url.endswith("/v2/account"):
            return True, {"equity": "1000", "cash": "500", "buying_power": "500"}
        if url.endswith("/v2/positions"):
            return True, [{"symbol": "HELD"}] if app.current_acct() == "graham" else []
        if "/v2/positions/" in url:
            return True, {"qty": "3", "unrealized_plpc": "0.1"}
        return True, []

    try:
        app.load_env = lambda *a, **k: None
        for a in ("SWING", "BOOK", "API"):
            os.environ.pop(f"ALPACA_{a}_KEY_ID", None)
        for a in ("GRAHAM", "MOMENTUM"):
            os.environ[f"ALPACA_{a}_KEY_ID"] = os.environ[f"ALPACA_{a}_SECRET_KEY"] = "x"
        os.environ["TELEGRAM_CHAT_ID"] = "42"
        with tempfile.TemporaryDirectory() as d:
            app.RATINGS_FILE = Path(d) / "r.json"
            app._tg["pending"].clear()
            app.api = fake_api
            app.tg_call = lambda m, **kw: calls.append((m, kw)) or {"message_id": 1}
            app.latest_prices = lambda syms: {s: {"p": 20.0} for s in syms}
            app.watchlist = lambda: [{"ticker": "UPP", "momentum_12_1": 0.2, "signal_kind": ""},
                                     {"ticker": "HELD", "momentum_12_1": 0.2, "signal_kind": ""},
                                     {"ticker": "WEAK", "momentum_12_1": -0.2, "signal_kind": ""}]
            app.momentum_ranking = lambda: {"rows": [{"ticker": "MOM"}]}
            app.ny_day = lambda: date(2026, 12, 23)
            data = {"HELD": [_row("down")], "UPP": [_row("up")], "WEAK": [_row("up")], "MOM": [_row("up")]}
            ratings.fetch = lambda s: data.get(s, [])
            body(calls, orders)
    finally:
        ratings.fetch = fetch
        for k, v in orig.items():
            setattr(app, k, v)
        app._tg["pending"].clear()
        os.environ.clear(); os.environ.update(env)


def _tok(sym):
    return next(t for t, st in app._tg["pending"].items() if st["sym"] == sym)


def _tap(sym, what="ok", frm=42):
    app.tg_handle_callback({"id": "c", "from": {"id": frm}, "data": f"{what}|{_tok(sym)}"})


def test_one_request_each_and_nothing_without_tap():
    def body(calls, orders):
        summary = app.ratings_check()
        assert sorted(st["sym"] for st in app._tg["pending"].values()) == ["HELD", "MOM", "UPP"]
        assert "3 בקשות" in summary and "WEAK" in summary and not orders
        n = len(calls)
        app.ratings_check()                                 # אותם שינויים לא נשלחים שוב
        assert len(calls) == n
        _tap("HELD", frm=99)
        assert not orders
        tok = _tok("HELD")
        _tap("HELD")
        app.tg_handle_callback({"id": "c", "from": {"id": 42}, "data": f"ok|{tok}"})
        assert orders == [("DELETE", "graham", "HELD")]
        _tap("UPP"); _tap("MOM", "no")
        assert orders[1:] == [("POST", "graham", "UPP")]
    _run(body)


def test_closed_market_sends_nothing():
    def body(calls, orders):
        app.ratings_check()
        _tap("HELD")
        assert not orders
    _run(body, open_=False)


def test_failed_fetch_is_reported():
    def body(calls, orders):
        def boom(s):
            raise RuntimeError("x")
        ratings.fetch = boom
        assert "לא הצלחתי לבדוק" in app.ratings_check() and not orders
        assert "day" not in app._ratings_state()
    _run(body)
