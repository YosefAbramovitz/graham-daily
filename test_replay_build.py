"""ההדמיה לענן (replay_build.py), על נתונים ואחסון מלאכותיים."""
import json
import subprocess
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

import history_store as hs
import replay_build as rb
import replay_sim as rs
import spy_sim
from test_history_store import S3
from test_replay_sim import frames as fake

NOW = datetime(2026, 12, 30, 3, 0, tzinfo=timezone.utc)


def data():
    O, H, L, C, V = fake(300)
    lists = [(datetime(2026, 9, 24, 3, tzinfo=timezone.utc),
              [{"ticker": "AAA", "signal_kind": "", "signal": "x", "value_rank": 1, "momentum_12_1": 0.2}])]
    return dict(zip(rb.FIELDS, (O, H, L, C, V))), lists


def test_same_result_as_the_laptop_screen():
    d, lists = data()
    day, files = rb.compute(d, lists, NOW, workers=2)
    C = d["close"]
    assert day == C.index[-1].date().isoformat() and list(files) == [x.date().isoformat() for x in C.index]
    for start in (list(files)[-60], list(files)[-1]):
        x = json.loads(files[start])
        same = lambda r: json.loads(json.dumps(r))
        assert x["accounts"]["swing"] == same(rs.swing_replay(d["open"], d["high"], d["low"], C, d["volume"], start, rs.CASH, day))
        assert x["accounts"]["graham"] == same(rs.graham_replay(d["open"], d["high"], C, lists, start, rs.CASH, day))
        assert x["funds"][0]["ret"] == rs.hold_replay(d["open"], C, "SPY", start, rs.CASH, day)["ret"]
        assert [f["symbol"] for f in x["funds"]] == [f[0] for f in spy_sim.FUNDS] and "error" in x["funds"][1]


def test_push_switches_last_and_keeps_the_previous():
    s3 = S3()
    s3.d["v/1/bars.pkl.gz"] = b"x"
    a = rb.push(s3, "2026-12-28", {"2026-12-28": "{}"}, NOW)
    b = rb.push(s3, "2026-12-29", {"2026-12-28": "{}", "2026-12-29": "{}"}, NOW)
    assert rb.read_latest(s3)["prefix"] == b["prefix"] and f"{a['prefix']}2026-12-28.json" in s3.d
    c = rb.push(s3, "2026-12-30", {"2026-12-30": "{}"}, NOW)
    assert not [k for k in s3.d if k.startswith(a["prefix"])] and f"{b['prefix']}2026-12-29.json" in s3.d
    assert rb.read_latest(s3)["days"] == ["2026-12-30"] and c["prefix"] in str(list(s3.d)) and "v/1/bars.pkl.gz" in s3.d


def test_failed_upload_keeps_the_old_pointer():
    s3 = S3()
    a = rb.push(s3, "2026-12-28", {"2026-12-28": "{}"}, NOW)
    real = s3.put_object

    def put(**k):
        if k["Key"].endswith("2026-12-29.json"):
            raise OSError("upload")
        real(**k)
    s3.put_object = put
    try:
        rb.push(s3, "2026-12-29", {"2026-12-28": "{}", "2026-12-29": "{}"}, NOW)
        assert False
    except OSError:
        pass
    assert rb.read_latest(s3) == a


def test_missing_symbols_are_fetched():
    d, _ = data()
    with tempfile.TemporaryDirectory() as t:
        p = Path(t) / "bars.pkl.gz"
        pd.to_pickle({f: x.astype("float32") for f, x in d.items()}, p, compression="gzip")
        asked = []

        def fetch(syms, start, end):
            asked.extend(syms)
            idx = d["close"].index[-5:]
            return {f: pd.DataFrame({"GLD": np.full(5, 7.0)}, index=idx) for f in rb.FIELDS}
        out = rb.frames(p, ["GLD", "AAA", "ZZZ"], date(2026, 1, 1), fetch)
    assert asked == ["GLD", "ZZZ"] and out["close"]["GLD"].iloc[-1] == 7.0 and out["close"].index.min() >= pd.Timestamp("2026-01-01")
    assert "ZZZ" not in out["close"].columns


def test_lists_come_from_every_commit():
    with tempfile.TemporaryDirectory() as t:
        git = lambda *a, **k: subprocess.run(["git", "-C", t, "-c", "user.name=x", "-c", "user.email=x@x", "-c", "commit.gpgsign=false", *a], check=True, capture_output=True, **k)
        git("init", "-q")
        import os
        for i, sym in enumerate(("AAA", "BBB")):
            (Path(t) / "tech_results.csv").write_text(f"ticker,signal_kind,signal,value_rank,momentum_12_1\n{sym},,x,1,0.2\n", encoding="utf-8")
            git("add", ".")
            git("commit", "-qm", "x", env={**os.environ, "GIT_COMMITTER_DATE": f"2026-10-0{i + 1}T05:00:00+02:00"})
        got = rb.git_lists(date(2026, 9, 1), t)
    assert [(a, r[0]["ticker"]) for a, r in got] == [(datetime(2026, 10, 1, 3, tzinfo=timezone.utc), "AAA"),
                                                    (datetime(2026, 10, 2, 3, tzinfo=timezone.utc), "BBB")]


if __name__ == "__main__":
    bad = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("OK  ", name)
            except Exception as exc:  # noqa: BLE001
                bad += 1
                print("FAIL", name, repr(exc))
    print(bad, "failures")
    raise SystemExit(bad)
