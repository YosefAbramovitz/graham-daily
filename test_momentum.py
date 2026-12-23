"""מומנטום: הדירוג, רשימת האיזון, ושליחה (מכירות קודם, בלי מינוף, רק בחשבון שלה)."""
import json
import os
import tempfile
from datetime import date
from pathlib import Path

import app
import momentum


def _bar(d, c):
    return {"t": f"{d}T05:00:00Z", "c": c}


def test_signal_days():
    assert momentum.signal_days(date(2027, 1, 4)) == (date(2026, 9, 30), date(2026, 12, 31))
    assert momentum.signal_days(date(2026, 12, 23)) == (date(2026, 8, 31), date(2026, 11, 30))


def test_rank_top_by_return_needs_both_days():
    ref, asof = date(2026, 9, 30), date(2026, 12, 31)
    bars = {f"S{i:02}": [_bar(ref, 100), _bar(asof, 100 + i)] for i in range(25)}
    bars["NEW"] = [_bar(asof, 500)]                      # אין היסטוריה של 3 חודשים
    top = momentum.rank(bars, ref, asof)
    assert len(top) == 20 and top[0]["ticker"] == "S24" and top[0]["rank"] == 1
    assert top[-1]["ticker"] == "S05" and abs(top[0]["ret"] - 0.24) < 1e-9


TOP = [{"ticker": f"T{i:02}", "rank": i + 1, "ret": 0.5 - i / 100} for i in range(20)]
PRICES = dict({r["ticker"]: 100.0 for r in TOP}, OLD=50.0)


def test_plan_empty_account_buys_20_equal():
    p = momentum.plan(TOP, {}, 10000, 10000, PRICES)
    assert len(p) == 20 and all(x["side"] == "buy" and x["value"] == 500 and x["qty"] == 5 for x in p)


def test_plan_sells_dropped_trims_and_tops_up():
    pos = {"OLD": {"qty": 10}, "T00": {"qty": 7}, "T01": {"qty": 3}, "T02": {"qty": 5.05}}
    p = momentum.plan(TOP, pos, 10000, 100, PRICES)
    by = {x["ticker"]: x for x in p}
    assert [x["side"] for x in p[:2]] == ["sell", "sell"]
    assert by["OLD"]["close_all"] and by["OLD"]["qty"] == 10
    assert by["T00"]["side"] == "sell" and by["T00"]["qty"] == 2
    assert by["T01"]["side"] == "buy" and by["T01"]["value"] <= 200
    assert "T02" not in by                                 # הפרש של 5$ לא שווה פקודה
    buys = sum(x["value"] for x in p if x["side"] == "buy")
    assert buys <= 100 + 500 + 200                         # מזומן ועוד המכירות, בלי מינוף


def test_auto_offer_once_a_month():
    a = momentum.auto_offer
    assert a(date(2027, 1, 4), {}, False) and not a(date(2026, 12, 23), {}, False)
    assert a(date(2026, 12, 23), {}, True)                 # תיק מושקע שפספס
    assert not a(date(2027, 1, 5), {"momentum_offered": "2027-01"}, True)
    assert not a(date(2027, 1, 5), {"momentum_done": "2027-01"}, True)


def _run(body, *, open_=True, fill=True, accounts=("MOMENTUM", "SWING", "GRAHAM")):
    names = ("api", "momentum_ranking", "latest_prices", "MOMENTUM_SELL_WAIT", "REMIND_FILE",
             "_OLD_REMIND_FILE")
    orig = {k: getattr(app, k) for k in names}
    env, mem, load = dict(os.environ), dict(app._remind_mem), app.load_env
    sent = []
    cash = {"v": 0.0}

    def fake_api(method, url, **kw):
        if url.endswith("/v2/clock"):
            return True, {"is_open": open_}
        if method == "POST":
            o = json.loads(kw["data"])
            sent.append(o)
            if o["side"] == "sell" and fill:
                cash["v"] += float(o["qty"]) * PRICES[o["symbol"]]
            return True, {"id": f"id{len(sent)}", "status": "accepted"}
        if "/v2/orders/" in url:
            return True, {"status": "filled" if fill else "accepted"}
        if url.endswith("/v2/account"):
            return True, {"equity": "10000", "cash": str(cash["v"])}
        if url.endswith("/v2/positions"):
            return True, [{"symbol": "OLD", "qty": "200", "current_price": "50"}]
        return True, []

    try:
        app.load_env = lambda *a, **k: None
        for a in ("MOMENTUM", "SWING", "GRAHAM", "BOOK", "API"):
            os.environ.pop(f"ALPACA_{a}_KEY_ID", None)
        for a in accounts:
            os.environ[f"ALPACA_{a}_KEY_ID"] = os.environ[f"ALPACA_{a}_SECRET_KEY"] = "x"
        with tempfile.TemporaryDirectory() as d:
            app.REMIND_FILE, app._OLD_REMIND_FILE = Path(d) / "r.json", Path(d) / "o.json"
            app._remind_mem.clear()
            app.api = fake_api
            app.momentum_ranking = lambda: {"rows": TOP, "asof": "2026-12-31", "ref": "2026-09-30"}
            app.latest_prices = lambda syms: {s: {"p": PRICES[s]} for s in syms}
            app.MOMENTUM_SELL_WAIT = 1
            body(sent)
    finally:
        for k, v in orig.items():
            setattr(app, k, v)
        app.load_env = load
        app._remind_mem.clear(); app._remind_mem.update(mem)
        os.environ.clear(); os.environ.update(env)


ALL = ["OLD"] + [r["ticker"] for r in TOP]


def test_execute_sells_first_then_buys_and_marks_month():
    def body(sent):
        with app.using("momentum"):
            out = app.execute_plan("momentum", ALL)
            assert len(out) == 21 and all(r["ok"] for r in out)
            assert sent[0]["side"] == "sell" and sent[0]["qty"] == "200.0"
            assert all(o["side"] == "buy" and o["notional"] == "500.00" for o in sent[1:])
            assert all("order_class" not in o for o in sent)
            assert app.momentum_plan()["plan"] == []            # לא פעמיים באותו חודש
    _run(body)


def test_unfilled_sells_block_buys():
    def body(sent):
        with app.using("momentum"):
            out = app.execute_plan("momentum", ALL)
        assert [o["side"] for o in sent] == ["sell"] and not all(r["ok"] for r in out)
        assert "momentum_done" not in app._remind_state()
    _run(body, fill=False)


def test_market_closed_sends_nothing():
    def body(sent):
        with app.using("momentum"):
            out = app.execute_plan("momentum", ALL)
        assert not sent and not out[0]["ok"]
    _run(body, open_=False)


def test_never_rebalances_another_account():
    def body(sent):
        with app.using("swing"):
            assert app.plan_for("momentum")["plan"] == []
            assert app.execute_plan("momentum", ALL) == [] and not sent
    _run(body)
    def no_keys(sent):
        assert app.execute_plan("momentum", ALL) == [] and not sent
        r = app.app.test_client().post("/api/plan/momentum/buy", json={"confirm": "BUY", "tickers": ALL},
                                       environ_base={"REMOTE_ADDR": "127.0.0.1"})
        assert r.status_code == 400 and not sent
    _run(no_keys, accounts=("SWING", "GRAHAM"))


def test_telegram_text_and_approval():
    def body(sent):
        calls, orig = [], app.tg_call
        os.environ["TELEGRAM_CHAT_ID"] = "42"
        app.tg_call = lambda m, **kw: calls.append((m, kw)) or {"message_id": 1}
        try:
            app.tg_offer(["momentum"])
            text = calls[0][1]["text"]
            assert "מכירה OLD" in text and "קנייה T00" in text and len(text) < 4096 and not sent
            tok = next(iter(app._tg["pending"]))
            app.tg_handle_callback({"id": "c", "from": {"id": 42}, "data": f"t|{tok}|m|T19"})
            app.tg_handle_callback({"id": "c", "from": {"id": 42}, "data": f"ok|{tok}"})
            assert len(sent) == 20 and "T19" not in [o["symbol"] for o in sent]
        finally:
            app.tg_call = orig
            app._tg["pending"].clear()
    _run(body)
