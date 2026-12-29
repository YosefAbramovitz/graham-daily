"""בקשות שמגיעות ממנהרת Cloudflare (חיבור מ-127.0.0.1) חייבות טוקן; המחשב עצמו לא."""
import tempfile
from pathlib import Path

import app

CF = {"Host": "graham-daily.trade", "Cf-Connecting-Ip": "203.0.113.7",
      "Cf-Ray": "x", "X-Forwarded-Proto": "https"}
KEYS = ("REMOTE", "PUBLIC", "TOKEN", "DEVICES_FILE", "_devices", "_failures", "TOKENS_FILE")


def _run(fn):
    saved = {k: getattr(app, k) for k in KEYS if hasattr(app, k)}
    with tempfile.TemporaryDirectory() as d:
        try:
            app.REMOTE, app.PUBLIC, app.TOKEN = True, True, "good-token"
            app.DEVICES_FILE = Path(d) / "devices.json"
            app.TOKENS_FILE = Path(d) / "link_tokens.json"
            if hasattr(app, "_devices"):
                app._devices = None
            app._failures = {}
            fn()
        finally:
            for k, v in saved.items():
                setattr(app, k, v)


def _get(headers, path="/api/devices", client=None):
    return (client or app.app.test_client()).get(
        path, headers=headers, base_url="http://" + headers["Host"],
        environ_base={"REMOTE_ADDR": "127.0.0.1"})


def test_laptop_itself_needs_no_token():
    def check():
        for host in ("127.0.0.1:5001", "localhost:5001", "[::1]:5001"):
            assert _get({"Host": host}).status_code == 200, host
    _run(check)


def test_tunnel_is_blocked_without_token():
    def check():
        assert _get(CF).status_code == 401
        assert _get(CF, "/").status_code == 401
        # גם אם רק אחד הסימנים נשאר
        assert _get({"Host": "graham-daily.trade"}).status_code == 403
        assert _get({"Host": "127.0.0.1:5001", "Cf-Ray": "x"}).status_code == 403
        assert _get({**CF, "Host": "127.0.0.1:5001"}).status_code == 401
        assert _get({**CF, "Cf-Connecting-Ip": "127.0.0.1"}).status_code == 401
        assert _get({**CF, "X-Forwarded-Proto": "http"}).status_code == 403
    _run(check)


def test_tunnel_link_approves_device():
    def check():
        c = app.app.test_client()
        r = _get(CF, "/?t=good-token", c)
        assert r.status_code == 302 and "Secure" in r.headers["Set-Cookie"]
        did = r.headers["Set-Cookie"].split(app.DEVICE_COOKIE + "=")[1].split(";")[0]
        c = app.app.test_client()
        c.set_cookie(app.DEVICE_COOKIE, did, domain="graham-daily.trade")
        r = _get(CF, client=c)
        assert r.status_code == 200 and r.get_json()["rows"][0]["ip"] == "203.0.113.7"
    _run(check)


def test_tunnel_guessing_locks_only_that_visitor():
    def check():
        for _ in range(app.FAIL_LIMIT):
            assert _get(CF, "/?t=bad").status_code == 401
        assert _get(CF, "/?t=good-token").status_code == 429
        assert _get({**CF, "Cf-Connecting-Ip": "203.0.113.8"}, "/?t=good-token").status_code == 302
    _run(check)


def test_link_uses_public_url():
    import os
    old = os.environ.pop("PUBLIC_URL", None)
    try:
        assert app.public_url() == ""
        for bad in ("http://graham-daily.trade", "https://", "graham-daily.trade"):
            os.environ["PUBLIC_URL"] = bad
            assert app.public_url() == "", bad
        for good in ("https://graham-daily.trade", " https://graham-daily.trade/ "):
            os.environ["PUBLIC_URL"] = good
            assert app.public_url() == "https://graham-daily.trade/", good
    finally:
        os.environ.pop("PUBLIC_URL", None)
        if old is not None:
            os.environ["PUBLIC_URL"] = old


def test_tunnel_refused_in_lan_mode():
    def check():
        app.PUBLIC = False
        assert _get(CF, "/?t=good-token").status_code == 403
    _run(check)
