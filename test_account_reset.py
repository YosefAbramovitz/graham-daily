"""אחרי איפוס חשבונות: חשבון סגור לא מוצג כאילו הוא חי, ונקודת התחלה ישנה של ההדמיה נזרקת."""
import os
import tempfile
from pathlib import Path

import app
import spy_sim


def test_closed_account_returns_no_stale_data():
    env, load, closed = dict(os.environ), app.load_env, app.requests.request
    calls = []
    try:
        app.load_env = lambda *a, **k: None
        os.environ["ALPACA_SWING_KEY_ID"] = os.environ["ALPACA_SWING_SECRET_KEY"] = "closed-key"
        app._status_cache["closed-key"] = (app.time.time(), "ACCOUNT_CLOSED")
        app.requests.request = lambda *a, **k: calls.append(a)
        with app.using("swing"):
            for method, path in (("GET", "/v2/account"), ("GET", "/v2/positions"),
                                 ("GET", "/v2/orders"), ("POST", "/v2/orders")):
                ok, data = app.api(method, app.base() + path)
                assert not ok and data["error"] == app.CLOSED_MSG
        assert not calls
    finally:
        app._status_cache.pop("closed-key", None)
        app.requests.request, app.load_env = closed, load
        os.environ.clear(); os.environ.update(env)


def test_sim_baseline_from_before_reset_is_replaced():
    names = ("api", "accounts_available", "_swing_bars", "last_trade", "SPY_SIM_FILE")
    orig = {k: getattr(app, k) for k in names}
    try:
        with tempfile.TemporaryDirectory() as d:
            app.SPY_SIM_FILE = Path(d) / "sim.json"
            spy_sim.save_settings(app.SPY_SIM_FILE, {"start": "2026-09-25", "cash": 10_000})
            app.accounts_available = lambda: ["swing"]
            app.api = lambda *a, **k: (True, {"created_at": "2026-12-23T10:00:00Z"})
            app._swing_bars = lambda *a: {}
            app.last_trade = lambda s: None
            app._spy_sim.update(data=None)
            app.fund_sim_rows()
            assert spy_sim.load_settings(app.SPY_SIM_FILE) == {"start": "2026-12-23", "cash": 1000.0}
    finally:
        for k, v in orig.items():
            setattr(app, k, v)
        app._spy_sim.update(data=None)
