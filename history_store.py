"""היסטוריית המחירים בענן: הקבצים שהבדיקות לאחור קוראות (variants_cache) נשמרים ב-Cloudflare R2.

GitHub Actions (history.yml) מוריד אותם, מוסיף את ימי המסחר החדשים ומעלה בחזרה. כך
ההיסטוריה מתעדכנת גם כשהמחשב כבוי. המקום ב-R2 פרטי: נתוני אלפקה לא מתפרסמים.

כל עדכון נשמר בתיקייה חדשה (v/<זמן>/), ורק בסוף manifest.json מצביע עליה. עדכון שנכשל
באמצע לא נוגע בגרסה הקודמת. נשמרות שלוש גרסאות.

    python history_store.py update            מוריד, מעדכן, בודק ומעלה (בונה הכול בפעם הראשונה)
    python history_store.py pull              רק מוריד ל-variants_cache

משתני סביבה: R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, ומפתח כלשהו של אלפקה.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional

import pandas as pd

import bars_update as bu

BUCKET = "graham-history"
MANIFEST = "manifest.json"
KEEP = 3
START = {"bars.pkl.gz": date(2016, 1, 1), "pit/bars.pkl.gz": date(2015, 1, 1)}
MIN_LAST_DAY = 0.97      # מהמניות שנסחרו ביום הקודם, כמה חייבות להופיע ביום החדש. פחות = תקלת נתונים
MIN_UNIVERSE = 1400      # פחות מזה = ויקיפדיה לא החזירה את אחד המדדים
MIN_BUILD = 0.90         # בבנייה ראשונה: כמה ממניות היקום חייבות לקבל נרות


class Bad(Exception):
    """נתונים חלקיים. לא מעלים, והגרסה הקודמת נשארת."""


# ---------- אחסון ----------
def client():
    import boto3
    from botocore.config import Config
    miss = [k for k in ("R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY") if not os.environ.get(k, "").strip()]
    if miss:
        raise SystemExit("חסרים סודות ב-GitHub: " + ", ".join(miss))
    url = os.environ["R2_ENDPOINT"].strip().rstrip("/")
    if not url.startswith("https://"):
        url = "https://" + url
    url = "/".join(url.split("/")[:3])               # הועתקה כתובת עם שם הדלי בסוף: מורידים אותו
    return boto3.client("s3", endpoint_url=url, region_name="auto",
                        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"].strip(),
                        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"].strip(),
                        config=Config(retries={"max_attempts": 5, "mode": "standard"},
                                      request_checksum_calculation="when_required",
                                      response_checksum_validation="when_required"))


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def read_manifest(s3) -> dict:
    from botocore.exceptions import ClientError
    try:
        return json.loads(s3.get_object(Bucket=BUCKET, Key=MANIFEST)["Body"].read())
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return {}                                # רק "לא קיים" אומר לבנות מחדש. כל תקלה אחרת עוצרת
        raise


def pull(s3, cache: Path) -> dict:
    man = read_manifest(s3)
    for name, sha in (man.get("files") or {}).items():
        p = cache / name
        p.parent.mkdir(parents=True, exist_ok=True)
        s3.download_file(BUCKET, f"{man['prefix']}{name}", str(p))
        if _sha(p) != sha:
            raise Bad(f"{name}: הקובץ שהורד לא תואם למה שהועלה")
    return man


def check_write(s3) -> None:
    """לפני בנייה של דקות ארוכות: המפתח מורשה גם לכתוב."""
    from botocore.exceptions import ClientError
    try:
        s3.put_object(Bucket=BUCKET, Key="write-test", Body=b"ok")
        s3.delete_object(Bucket=BUCKET, Key="write-test")
    except ClientError as exc:
        raise Bad(f"המפתח של R2 לא מורשה לכתוב ({exc.response.get('Error', {}).get('Code')}). "
                  "צריך הרשאת Object Read & Write על graham-history") from exc


def push(s3, cache: Path, names: Iterable[str], info: dict, now: Optional[datetime] = None) -> dict:
    now = now or datetime.now(timezone.utc)
    prefix = f"v/{now:%Y%m%dT%H%M%S}/"
    man = {"prefix": prefix, "at": f"{now:%Y-%m-%dT%H:%M:%SZ}", "files": {}, **info}
    for name in names:
        s3.upload_file(str(cache / name), BUCKET, prefix + name)
        man["files"][name] = _sha(cache / name)
    s3.put_object(Bucket=BUCKET, Key=MANIFEST, Body=json.dumps(man, ensure_ascii=False).encode(),
                  ContentType="application/json")
    clean(s3, prefix)
    return man


def clean(s3, current: str) -> None:
    """משאיר את שלוש הגרסאות האחרונות. נוגע רק בתיקיות v/."""
    keys = [o["Key"] for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix="v/")
            for o in page.get("Contents", [])]
    keep = set(sorted({"/".join(k.split("/")[:2]) + "/" for k in keys})[-KEEP:]) | {current}
    for k in keys:
        if "/".join(k.split("/")[:2]) + "/" not in keep:
            s3.delete_object(Bucket=BUCKET, Key=k)


# ---------- נתונים ----------
def fetch(symbols: Iterable[str], start: date, end: date) -> Dict[str, pd.DataFrame]:
    """כמו bars_update.fetch, דרך app._swing_bars: סימול בעייתי אחד לא מפיל קבוצה שלמה."""
    import app
    got = app._swing_bars(sorted(set(symbols)), start, end)
    frames: Dict[str, dict] = {f: {} for f in bu.FIELDS.values()}
    for sym, bs in got.items():
        if bs:
            idx = pd.to_datetime([str(b["t"])[:10] for b in bs])
            for k, f in bu.FIELDS.items():
                frames[f][sym] = pd.Series([float(b[k]) for b in bs], index=idx)
    out = {}
    for f, d in frames.items():
        df = pd.DataFrame(d).sort_index()
        out[f] = df[~df.index.duplicated(keep="last")].astype("float32")
    return out


def check(old: Optional[pd.DataFrame], new: pd.DataFrame) -> None:
    """הטבלה החדשה לא קטנה מהישנה, וכל יום שנוסף מלא."""
    if old is not None:
        if new.index.max() < old.index.max() or new.index.min() > old.index.min():
            raise Bad("ימים נעלמו מההיסטוריה")
        if len(old.columns.difference(new.columns)):
            raise Bad("מניות נעלמו מההיסטוריה")
        a, b = int(old.notna().sum().sum()), int(new.reindex(index=old.index, columns=old.columns).notna().sum().sum())
        if b < 0.995 * a:
            raise Bad(f"מחירים ישנים נעלמו ({a - b})")
    days = new.index if old is None else new.index[new.index > old.index.max()]
    for d in days[-15:]:
        i = new.index.get_loc(d)
        if i and new.iloc[i].notna().sum() < MIN_LAST_DAY * new.iloc[i - 1].notna().sum():
            raise Bad(f"{d.date()}: מחירים רק ל-{int(new.iloc[i].notna().sum())} מניות")


def whole(fetcher: Callable) -> Callable:
    """מניה שההיסטוריה שלה מוחלפת (פיצול, דיבידנד) חייבת להגיע. אחרת הימים הישנים והחדשים לא באותו קנה מידה."""
    def get(symbols, start, end):
        out = fetcher(symbols, start, end)
        if start < end - timedelta(days=300):
            lost = set(symbols) - set(out["close"].columns if "close" in out else [])
            if lost:
                raise Bad(f"{len(lost)} מניות לא הורדו מחדש אחרי פיצול או דיבידנד")
        return out
    return get


def add_missing(path: Path, want: Iterable[str], skip: Iterable[str], today: date, fetcher: Callable) -> List[str]:
    """מניות שנכנסו למדד אחרי הבנייה. מחזיר את אלה שאין להן נרות, כדי לא לבקש אותן כל יום."""
    data = pd.read_pickle(path)
    miss = sorted(set(want) - set(data["close"].columns) - set(skip))
    if not miss:
        return []
    more = fetcher(miss, START[_name(path)], today)
    have = set(more["close"].columns)
    if have:
        idx = data["close"].index
        out = {f: pd.concat([df, more[f].reindex(index=idx)], axis=1).astype("float32") for f, df in data.items()}
        pd.to_pickle(out, path, compression="gzip")
        print(f"{_name(path)}: נוספו {len(have)} מניות", flush=True)
    return sorted(set(miss) - have)


def _name(path: Path) -> str:
    return "pit/bars.pkl.gz" if path.parent.name == "pit" else "bars.pkl.gz"


def build(path: Path, want: Iterable[str], today: date, fetcher: Callable) -> List[str]:
    want = sorted(set(want))
    data = fetcher(want, START[_name(path)], today)
    have = set(data["close"].columns)
    print(f"{_name(path)}: נבנה עם {len(have)} מניות מתוך {len(want)}", flush=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    pd.to_pickle(data, path, compression="gzip")
    return sorted(set(want) - have)


def universe() -> List[str]:
    from graham_screener import get_sp1500_tickers
    t = get_sp1500_tickers()
    return t if len(t) >= MIN_UNIVERSE else []


def members() -> tuple:
    """(טבלת ההרכב ההיסטורי של S&P 500, כל הסימולים שהיו בו מאז 2014)."""
    import survivor_build as sb
    c = sb.components()
    rows = c[c.date >= pd.Timestamp(START["pit/bars.pkl.gz"]) - pd.Timedelta(days=400)]
    return c, sorted({t for x in rows.tickers for t in x.split(",")})


def refresh(cache: Path, today: date, fetcher: Callable = fetch, uni: Callable = universe,
            mem: Callable = members) -> dict:
    """מעדכן את שני הקבצים במקום. זורק Bad אם הנתונים חלקיים."""
    miss_file = cache / "missing.json"
    known = json.loads(miss_file.read_text(encoding="utf-8")) if miss_file.exists() else {}
    want_main = uni()
    try:
        comp, want_pit = mem()
    except Exception as exc:  # noqa: BLE001 - מקור חיצוני. ההרכב השמור מספיק לעדכון המחירים
        if not (cache / "pit" / "components.csv").exists():
            raise Bad(f"הרכב S&P 500 ההיסטורי לא נטען ({type(exc).__name__})") from exc
        print(f"הרכב S&P 500 לא נטען ({type(exc).__name__}), ממשיכים עם השמור", flush=True)
        comp, want_pit = None, []
    info, changed = {}, False
    for name, want in (("bars.pkl.gz", want_main), ("pit/bars.pkl.gz", want_pit)):
        p = cache / name
        if p.exists():
            old = pd.read_pickle(p)["close"]
            print(bu.update(p, today=today, fetcher=whole(fetcher)).replace(str(p), name), flush=True)
            gone = add_missing(p, want, known.get(name, []), today, fetcher) if want else []
            known[name] = sorted(set(known.get(name, [])) | set(gone))
        else:
            if not want:
                raise Bad("רשימת המניות חלקית, לא בונים ממנה")
            old = None
            known[name] = build(p, set(want) | {"SPY"}, today, fetcher)
        new = pd.read_pickle(p)["close"]
        # ב-pit חסרות תמיד מניות שנמחקו מזמן, ולכן הסף שם נמוך יותר
        if old is None and new.shape[1] < (MIN_BUILD if name == "bars.pkl.gz" else 0.6) * len(want):
            raise Bad(f"{name}: נרות רק ל-{new.shape[1]} מתוך {len(want)} מניות")
        if "SPY" not in new.columns:
            raise Bad(f"{name}: חסר SPY")
        check(old, new)
        changed |= old is None or new.shape != old.shape
        info[name] = {"stocks": int(new.shape[1]), "first": str(new.index.min().date()), "last": str(new.index.max().date())}
    if comp is not None:
        comp.to_csv(cache / "pit" / "components.csv", index=False)
    miss_file.write_text(json.dumps(known, indent=0), encoding="utf-8")
    return {"info": info, "changed": changed}


FILES = ("bars.pkl.gz", "pit/bars.pkl.gz", "pit/components.csv", "missing.json")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["update", "pull"])
    ap.add_argument("--cache", default="variants_cache")
    a = ap.parse_args()
    cache = Path(a.cache)
    cache.mkdir(parents=True, exist_ok=True)
    s3 = client()
    try:
        man = pull(s3, cache)
        if a.what == "pull":
            if not man:
                raise Bad("עוד אין היסטוריה ב-R2")
            print(f"הורד: {man['info']}")
            return 0
        check_write(s3)
        import app
        res = refresh(cache, app.last_closed_day())      # רק ימים שנסגרו
        if not res["changed"]:
            print("אין ימי מסחר חדשים, לא הועלה כלום")
            return 0
        man = push(s3, cache, FILES, {"info": res["info"]})
        print(f"הועלה: {man['info']}")
        return 0
    except Bad as exc:
        print(f"לא הועלה כלום: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
