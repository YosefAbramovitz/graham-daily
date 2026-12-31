"""מסך "מה היה אילו" בענן: ההדמיה (replay_sim.py) לכל יום התחלה בשלוש השנים האחרונות.

רץ ב-GitHub Actions (history.yml) אחרי עדכון היסטוריית המחירים, ושומר בדלי הפרטי ב-R2:
  replay/<יום>-<גרסה>-<זמן>/<יום התחלה>.json     תוצאה אחת לכל יום מסחר
  replay/latest.json                             מצביע על התיקייה, עם רשימת הימים. נכתב אחרון

המסך בענן רק קורא קובץ מוכן, כי תוכנית Cloudflare החינמית לא מספיקה לחישוב עצמו.
התוצאה זהה ל-_replay_run ב-app.py: אותם כללים, אותן קרנות ואותן רשימות של גראהם.

    python replay_build.py            אחרי history_store.py, על variants_cache/bars.pkl.gz
"""
from __future__ import annotations

import json
import multiprocessing as mp
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple

import pandas as pd

import history_store as hs
import replay_sim
import spy_sim
import swing

VERSION = 1                  # להעלות כשהכללים או מבנה התוצאה משתנים: מחשב הכול מחדש
YEARS = 3
PREFIX = "replay/"
LATEST = PREFIX + "latest.json"
FIELDS = ("open", "high", "low", "close", "volume")
_g: dict = {}                # הנתונים המשותפים לתהליכים (fork), כדי לא להעתיק אותם לכל יום


def git_lists(since: date, repo: str = ".") -> List[Tuple[datetime, List[dict]]]:
    """[(זמן ה-commit, שורות)] לכל גרסה של tech_results.csv, כמו app._tech_lists אבל מ-git המקומי."""
    run = lambda *a: subprocess.run(["git", "-C", repo, *a], capture_output=True, check=True).stdout.decode("utf-8-sig")
    if run("rev-parse", "--is-shallow-repository").strip() == "true":
        raise hs.Bad("ההיסטוריה של git חלקית (צריך fetch-depth: 0)")
    out = []
    for line in run("log", f"--since={since - timedelta(days=10)}", "--format=%H %cI", "--", "tech_results.csv").splitlines():
        sha, at = line.split()
        try:
            text = run("show", f"{sha}:tech_results.csv")
        except subprocess.CalledProcessError:        # הקובץ נמחק ב-commit הזה
            continue
        out.append((datetime.fromisoformat(at).astimezone(timezone.utc), replay_sim.parse_list(text)))
    return sorted(out, key=lambda x: x[0])


def frames(path: Path, need: Iterable[str], first: date, fetcher: Callable = hs.fetch) -> Dict[str, pd.DataFrame]:
    """הנרות מהיסטוריית המחירים, ועוד מה שאין בה: קרנות הסל ומניות גראהם שיצאו מהמדד."""
    data = pd.read_pickle(path)
    data = {f: data[f][data[f].index >= pd.Timestamp(first)].astype("float64") for f in FIELDS}
    idx, have = data["close"].index, data["close"].columns
    miss = sorted(set(need) - set(have))
    if miss:
        more = fetcher(miss, first, idx[-1].date())
        data = {f: pd.concat([data[f], more[f].reindex(index=idx).astype("float64")], axis=1) for f in FIELDS}
    return data


def one(start: str) -> str:
    """תוצאה אחת, באותו מבנה כמו /api/replay במחשב."""
    d, day, lists, cash = _g["d"], _g["day"], _g["lists"], replay_sim.CASH
    O, H, L, C, V = (d[f] for f in FIELDS)
    funds = []
    for sym, name, fund in spy_sim.FUNDS:
        base = {"id": sym, "label": name, "fund": fund, "symbol": sym}
        if sym not in C.columns or not C[sym].notna().any():
            funds.append({**base, "error": f"אין נרות ל-{sym}"})
            continue
        r = replay_sim.hold_replay(_g["fo"], _g["fc"], sym, start, cash, day)
        if sym != "SPY":
            r.pop("points")                          # בגרף מופיעה רק SPY
        funds.append({**r, **base})
    return json.dumps({
        "start": start, "day": day, "computed_at": _g["at"], "cash": cash,
        "priced": int(C.iloc[-1].notna().sum()), "lists_from": lists[0][0].date().isoformat() if lists else None,
        "accounts": {"swing": replay_sim.swing_replay(O, H, L, C, V, start, cash, day, ready=_g["ready"]),
                     "graham": replay_sim.graham_replay(O, H, C, lists, start, cash, day)},
        "funds": funds}, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def compute(data: Dict[str, pd.DataFrame], lists, now: datetime, years: int = YEARS,
            workers: Optional[int] = None) -> Tuple[str, Dict[str, str]]:
    """(יום המסחר האחרון, {יום התחלה: JSON}) לכל ימי המסחר בטווח."""
    C = data["close"]
    last = C.index[-1]
    funds = [f[0] for f in spy_sim.FUNDS if f[0] in C.columns]
    starts = [d.date().isoformat() for d in C.index if d >= last - pd.Timedelta(days=365 * years)]
    _g.update(d=data, day=last.date().isoformat(), lists=lists, at=f"{now:%Y-%m-%dT%H:%M:%SZ}",
              fo=data["open"][funds], fc=C[funds],
              ready=replay_sim.swing_ready(C, data["high"], data["low"], data["volume"]))
    with mp.get_context("fork").Pool(workers) as pool:
        return _g["day"], dict(zip(starts, pool.map(one, starts, chunksize=4)))


def read_latest(s3) -> dict:
    from botocore.exceptions import ClientError
    try:
        return json.loads(s3.get_object(Bucket=hs.BUCKET, Key=LATEST)["Body"].read())
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return {}
        raise


def push(s3, day: str, files: Dict[str, str], now: datetime) -> dict:
    prefix = f"{PREFIX}{day}-{VERSION}-{now:%H%M%S}/"
    old = read_latest(s3).get("prefix")
    put = lambda kv: s3.put_object(Bucket=hs.BUCKET, Key=f"{prefix}{kv[0]}.json", Body=kv[1].encode(),
                                   ContentType="application/json; charset=utf-8")
    with ThreadPoolExecutor(16) as ex:
        list(ex.map(put, files.items()))
    man = {"day": day, "version": VERSION, "at": f"{now:%Y-%m-%dT%H:%M:%SZ}", "prefix": prefix, "days": sorted(files)}
    s3.put_object(Bucket=hs.BUCKET, Key=LATEST, Body=json.dumps(man).encode(), ContentType="application/json")
    # הגרסה הקודמת נשארת: בקשה שקראה את latest.json רגע לפני ההחלפה עוד צריכה אותה
    keys = [o["Key"] for page in s3.get_paginator("list_objects_v2").paginate(Bucket=hs.BUCKET, Prefix=PREFIX)
            for o in page.get("Contents", [])]
    drop = [k for k in keys if k != LATEST and not k.startswith(prefix) and not (old and k.startswith(old))]
    with ThreadPoolExecutor(16) as ex:
        list(ex.map(lambda k: s3.delete_object(Bucket=hs.BUCKET, Key=k), drop))
    return man


def main() -> int:
    s3, path, now = hs.client(), Path("variants_cache") / "bars.pkl.gz", datetime.now(timezone.utc)
    try:
        day = str(pd.read_pickle(path)["close"].index[-1].date())
        old = read_latest(s3)
        if old.get("day") == day and old.get("version") == VERSION:
            print(f"ההדמיה כבר מעודכנת ל-{day}")
            return 0
        since = date.fromisoformat(day) - timedelta(days=365 * YEARS)
        lists = git_lists(since)
        need = {f[0] for f in spy_sim.FUNDS} | {r["ticker"] for _, rows in lists for r in rows}
        data = frames(path, need, since - timedelta(days=swing.HISTORY_DAYS))
        day, files = compute(data, lists, now)
        push(s3, day, files, now)
        print(f"ההדמיה חושבה ל-{len(files)} ימי התחלה עד {day}, {len(lists)} רשימות גראהם, "
              f"{sum(map(len, files.values())) >> 20}MB, {(datetime.now(timezone.utc) - now).seconds} שניות")
        return 0
    except hs.Bad as exc:
        print(f"ההדמיה לא עודכנה: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
