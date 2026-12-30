"""היסטוריית המחירים ב-R2 (history_store.py), על נתונים ואחסון מלאכותיים."""
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

import history_store as hs

DAYS = pd.bdate_range("2025-01-01", "2026-01-30")
COMP = pd.DataFrame({"date": [pd.Timestamp("2024-01-02")], "tickers": ["S0,S1,S2"]})


class S3:
    """אחסון בזיכרון. fail: שם קובץ שההעלאה שלו נכשלת."""
    def __init__(self):
        self.d, self.fail = {}, None

    def get_object(self, Bucket, Key):
        from botocore.exceptions import ClientError
        import io
        if Key not in self.d:
            raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
        return {"Body": io.BytesIO(self.d[Key])}

    def put_object(self, Bucket, Key, Body, ContentType=None):
        self.d[Key] = Body

    def upload_file(self, path, bucket, key):
        if self.fail and key.endswith(self.fail):
            raise OSError("upload")
        self.d[key] = Path(path).read_bytes()

    def download_file(self, bucket, key, path):
        Path(path).write_bytes(self.d[key])

    def delete_object(self, Bucket, Key):
        del self.d[Key]

    def get_paginator(self, _):
        d = self.d

        class P:
            def paginate(self, Bucket, Prefix):
                yield {"Contents": [{"Key": k} for k in list(d) if k.startswith(Prefix)]}
        return P()


def fetcher(drop=(), scale=None, log=None):
    def get(syms, start, end):
        if log is not None:
            log.append((sorted(syms), start))
        idx = DAYS[(DAYS.date >= start) & (DAYS.date <= end)]
        cols = [s for s in sorted(syms) if s not in drop]
        base = {c: (scale or {}).get(c, 1.0) * np.full(len(idx), 10.0) for c in cols}
        return {f: pd.DataFrame(base, index=idx).astype("float32") for f in ("open", "high", "low", "close", "volume")}
    return get


UNI = [f"S{i}" for i in range(100)]


def run(cache, day, f, uni=None, comp=COMP):
    return hs.refresh(cache, day, f, lambda: UNI if uni is None else uni, lambda: (comp, ["S0", "S1", "S2"]))


def bad(fn):
    try:
        fn()
    except hs.Bad:
        return True
    return False


def test_build_update_and_restore():
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        s3, cache = S3(), Path(a)
        assert hs.pull(s3, cache) == {}
        r = run(cache, date(2026, 1, 15), fetcher(drop=("S5",)))
        assert r["changed"] and r["info"]["bars.pkl.gz"]["stocks"] == 100          # 99 ו-SPY
        man = hs.push(s3, cache, hs.FILES, {"info": r["info"]})
        other = Path(b)
        assert hs.pull(s3, other)["prefix"] == man["prefix"]
        log = []
        r = run(other, date(2026, 1, 16), fetcher(drop=("S5",), log=log), uni=UNI + ["NEW"])
        c = pd.read_pickle(other / "bars.pkl.gz")["close"]
        assert str(c.index.max().date()) == "2026-01-16" and "NEW" in c.columns and len(c["NEW"].dropna()) == len(c)
        assert not any("S5" in x for x, _ in log)                                   # מניה בלי נרות לא נדרשת שוב
        assert not run(other, date(2026, 1, 16), fetcher(), uni=UNI + ["NEW"])["changed"]


def test_partial_data_is_refused():
    with tempfile.TemporaryDirectory() as a:
        cache = Path(a)
        assert bad(lambda: run(cache, date(2026, 1, 15), fetcher(drop=set(UNI[:40]))))
        assert bad(lambda: run(Path(a) / "x", date(2026, 1, 15), fetcher(), uni=[]))
        cache = Path(a) / "ok"
        run(cache, date(2026, 1, 15), fetcher())
        assert bad(lambda: run(cache, date(2026, 1, 16), fetcher(drop=set(UNI[:10]))))   # יום חדש בלי עשירית מהמניות


def test_membership_source_down():
    def down():
        raise OSError("404")
    with tempfile.TemporaryDirectory() as a:
        cache = Path(a)
        assert bad(lambda: hs.refresh(cache, date(2026, 1, 15), fetcher(), lambda: UNI, down))
        run(cache, date(2026, 1, 15), fetcher())
        r = hs.refresh(cache, date(2026, 1, 16), fetcher(), lambda: UNI, down)
        assert r["changed"] and r["info"]["pit/bars.pkl.gz"]["last"] == "2026-01-16"
        assert (cache / "pit" / "components.csv").exists()


def test_dividend_needs_the_whole_history():
    with tempfile.TemporaryDirectory() as a:
        cache = Path(a)
        run(cache, date(2026, 1, 15), fetcher())
        half = fetcher(scale={"S7": 0.5})
        run(cache, date(2026, 1, 16), half)
        c = pd.read_pickle(cache / "bars.pkl.gz")["close"]["S7"]
        assert c.nunique() == 1 and abs(c.iloc[0] - 5) < 1e-6

        def lost(syms, start, end):
            out = fetcher(scale={"S8": 0.5})(syms, start, end)
            return {k: v.drop(columns=["S8"]) for k, v in out.items()} if "S8" in syms and len(syms) < 5 else out
        assert bad(lambda: run(cache, date(2026, 1, 20), lost))


def test_failed_upload_keeps_the_old_version():
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        s3, cache, t = S3(), Path(a), datetime(2026, 1, 15, tzinfo=timezone.utc)
        r = run(cache, date(2026, 1, 15), fetcher())
        first = hs.push(s3, cache, hs.FILES, r, now=t)
        s3.fail = "components.csv"
        try:
            hs.push(s3, cache, hs.FILES, r, now=t + timedelta(days=1))
            raise AssertionError("no error")
        except OSError:
            pass
        assert hs.pull(s3, Path(b))["prefix"] == first["prefix"]
        s3.fail = None
        for i in range(2, 7):
            last = hs.push(s3, cache, hs.FILES, r, now=t + timedelta(days=i))
        vs = {k.split("/")[1] for k in s3.d if k.startswith("v/")}
        assert len(vs) == hs.KEEP and last["prefix"].split("/")[1] in vs and hs.MANIFEST in s3.d
        s3.d[last["prefix"] + "bars.pkl.gz"] = b"broken"
        assert bad(lambda: hs.pull(s3, Path(b)))


def test_other_storage_errors_do_not_rebuild():
    from botocore.exceptions import ClientError

    class Denied(S3):
        def get_object(self, **_):
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "GetObject")
    try:
        hs.read_manifest(Denied())
        raise AssertionError("no error")
    except ClientError:
        pass


def test_read_only_key_is_found_before_the_build():
    from botocore.exceptions import ClientError

    class ReadOnly(S3):
        def put_object(self, **_):
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "PutObject")
    assert bad(lambda: hs.check_write(ReadOnly()))
    s3 = S3()
    hs.check_write(s3)
    assert not s3.d


def test_old_symbols_become_current():
    import survivor_build as sb
    c = pd.DataFrame({"date": pd.to_datetime(["2014-01-02", "2015-07-01", "2022-07-01"]), "tickers": ["WLP,GCI,BRK.B", "ANTM,TGNA,BRK.B", "ELV,GCI"]})
    ch = pd.DataFrame([["2014-12-03", "remove", "WLP", "rename", "ANTM"], ["2015-06-29", "remove", "GCI", "rename", "TGNA"],
                       ["2022-06-28", "remove", "ANTM", "rename", "ELV"], ["2016-01-04", "remove", "BRK.B", "replacement", "X"]],
                      columns=["date", "action", "ticker", "reason", "related"])
    # GCI חזר אחר כך כחברה אחרת, ולכן בשורה האחרונה הוא נשאר
    assert list(sb.current_symbols(c, ch).tickers) == ["BRK-B,ELV,TGNA", "BRK-B,ELV,TGNA", "ELV,GCI"]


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
