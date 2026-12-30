"""הבוט בענן: בקשות חתומות, פקודה מטופלת רק אחרי שהענן אישר אותה, ו-TG_CLOUD=0 מחזיר למחשב."""
import hashlib
import hmac
import os

import app


class Resp:
    def __init__(self, status, body):
        self.status_code, self._b = status, body
        self.ok = status < 400

    def json(self):
        return self._b


def _run(fn, answers):
    calls, real, load, old = [], app.requests.post, app.load_env, dict(os.environ)
    os.environ.update(TELEGRAM_BOT_TOKEN="bot-secret", TELEGRAM_CHAT_ID="42")
    os.environ.pop("TG_CLOUD", None)
    app.load_env = lambda: None          # לא לגעת ב-.env האמיתי

    def post(url, **kw):
        calls.append((url, kw["json"]))
        return answers.pop(0)
    app.requests.post = post
    try:
        fn(calls)
    finally:
        app.requests.post, app.load_env = real, load
        os.environ.clear()
        os.environ.update(old)


def test_only_accepted_updates_are_handled():
    def check(calls):
        assert [u["update_id"] for u in app._cloud_take()] == [6]
        url, body = calls[0]
        assert url == app.VIEW_URL + "?t=bot" and calls[1][1]["accept"] == [5, 6]
        want = hmac.new(b"bot-secret", f"gd-bot-poll|{body['at']}".encode(), hashlib.sha256).hexdigest()
        assert body["sig"] == want and "bot-secret" not in str(calls)
    _run(check, [Resp(200, {"ok": True, "updates": [{"update_id": 5}, {"update_id": 6}]}),
                 Resp(200, {"ok": True, "accepted": [6]})])


def test_nothing_is_handled_when_accept_fails():
    _run(lambda calls: _eq(app._cloud_take(), []),
         [Resp(200, {"ok": True, "updates": [{"update_id": 5}]}), Resp(500, {})])


def _eq(a, b):
    assert a == b, (a, b)


def test_webhook_is_set_only_after_cloud_answers():
    def check(calls):
        assert not app._cloud_connect() and len(calls) == 1 and app._cloud["pause"] == 200
        assert app._cloud_connect()
        url, body = calls[-1]
        assert url.endswith("/setWebhook") and body["url"] == app.VIEW_URL + "tg"
        assert body["secret_token"] == hashlib.sha256(b"gd-webhook|bot-secret").hexdigest()
    _run(check, [Resp(401, {}), Resp(200, {"ok": True, "updates": []}), Resp(200, {"ok": True, "result": True})])


def test_morning_is_sent_from_one_place():
    def check(_):
        app._cloud["trade"] = None
        assert app.cloud_morning()                       # עוד לא ידוע: מחכים
        app._cloud_call(wait=False)
        assert not app.cloud_morning()                   # ענן ישן בלי השדה: המחשב שולח
        app._cloud_call(wait=False)
        assert app.cloud_morning()
        app._cloud_call(accept=[1])                      # תשובה בלי השדה לא משנה את המצב
        assert app.cloud_morning()
        app.api, real = (lambda *a, **k: (_ for _ in ()).throw(AssertionError("api"))), app.api
        try:
            app.remind_tick()
            app.ratings_tick()
        finally:
            app.api = real
        os.environ["TG_CLOUD"] = "0"
        assert not app.cloud_morning()
        app._cloud["trade"] = None
    _run(check, [Resp(200, {"ok": True}), Resp(200, {"ok": True, "trade": "cloud"}), Resp(200, {"ok": True})])


def test_switch_back_to_laptop():
    def check(_):
        assert app.cloud_bot()
        os.environ["TG_CLOUD"] = "0"
        assert not app.cloud_bot()
    _run(check, [])


def test_no_link_when_main_address_is_in_the_cloud():
    real = app.telegram_chat, app.link_message
    made = []
    app.telegram_chat = lambda bot: "42"
    app.link_message = lambda link, head: made.append(link) or "text"

    def check(calls):
        app._cloud["main"] = None
        assert "/link" in app.send_link_telegram("L") and not made            # הענן לא ענה: לא שולחים קישור שגוי
        assert "/link" in app.send_link_telegram("L") and not made            # הענן ענה שהכתובת אצלו
        assert not any("sendMessage" in u for u, _ in calls)
        app.send_link_telegram("L")
        assert made == ["L"]                                                  # הכתובת חזרה למחשב
        app._cloud["main"] = None
    try:
        _run(check, [Resp(500, {}), Resp(200, {"ok": True, "main": "cloud"}),
                     Resp(200, {"ok": True, "main": "laptop"}), Resp(200, {"ok": True})])
    finally:
        app.telegram_chat, app.link_message = real


def main() -> int:
    fails = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
                print(f"ok   {name}")
            except AssertionError as exc:
                fails += 1
                print(f"FAIL {name}: {exc}")
    print(f"\n{fails} failures")
    return 1 if fails else 0


if __name__ == "__main__":
    raise SystemExit(main())
