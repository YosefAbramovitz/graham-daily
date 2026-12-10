"""
בדיקה לאחור של תוכנית מסחר לפי הספר "הקוד הטכני" (זיו סגל, 2009).

הכללים מהספר, בגרסה מכנית (כל מה שידוע בסגירת יום האות; כניסה למחרת בפתיחה):
  * שוק: SPY מעל ממוצע 200 (לסחור עם המגמה הראשית).
  * מניה במגמה ראשית עולה: סגירה מעל ממוצע 200, ממוצע 50 מעל ממוצע 200, ממוצע 50 עולה.
  * חוזק יחסי (וויקוף, "מניות חזקות מהשוק"): תשואת 6 חודשים גבוהה מזו של SPY.
  * תיקון (שפל של גל משני): השפל ב-5 הימים האחרונים נגע בממוצע 20 או ירד מתחתיו.
  * אות: חזרה מעל ממוצע 20 (סגירה מעליו היום, מתחתיו אתמול).
  * סטופ ראשוני: מתחת לשפל של N הימים האחרונים (תמיכה קרובה).
  * יחס סיכוי-סיכון: היעד הוא שיא 60 הימים (התנגדות). נכנסים רק אם (יעד - כניסה) לפחות
    פי RR מ-(כניסה - סטופ).
  * סטופ שימור רווח: כל יום עולה לשפל של N הימים האחרונים, ולעולם לא יורד. אין יעד ואין זמן.
  * כניסה בשני חלקים (אופציונלי): חצי בכניסה, החצי השני כשהסגירה +1R מעל הכניסה, ואז
    הסטופ עולה לפחות לנקודת הכניסה.
  * גודל: 5% מההון לפוזיציה (הספר: 3-5%), עד 20 פוזיציות.

הפרמטרים נבחרים על 2016-2020 (שארפ) ונשפטים על 2021-2025, גם על הרכב S&P 500 ההיסטורי
(בלי הטיית שורדים). השוואה ל-SPY באותן תקופות.

    python book_sim.py
"""
from __future__ import annotations

import itertools
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

import book
from stop_fix_sim import membership
from swing_sim import COST, MIN_DOLLAR_VOL, MIN_PRICE, SPLIT, pstats

CACHE = Path("variants_cache")


class BookData:
    def __init__(self, path: Path):
        b = pd.read_pickle(path / "bars.pkl.gz")
        C = b["close"].astype("float64")
        self.idx, self.cols = C.index, list(C.columns)
        f = lambda k: b[k].reindex(index=self.idx, columns=self.cols).astype("float64")
        O, H, L, V = f("open"), f("high"), f("low"), f("volume")
        self.O, self.H, self.L, self.C = O.to_numpy(), H.to_numpy(), L.to_numpy(), C.to_numpy()
        sma = lambda x, n: x.rolling(n, min_periods=n).mean()
        s20, s50, s200 = sma(C, 20), sma(C, 50), sma(C, 200)
        dv20 = sma(C * V, 20)
        spy = C["SPY"]
        self.spy_col = self.cols.index("SPY")
        self.spy_ok = (spy > sma(spy, 200)).to_numpy()
        mom = C / C.shift(126) - 1
        self.mom = mom.to_numpy()
        liquid = (C >= MIN_PRICE) & (dv20 >= MIN_DOLLAR_VOL)
        trend = (C > s200) & (s50 > s200) & (s50 > s50.shift(5))
        rs = mom.gt(mom["SPY"], axis=0)
        pull = (L <= s20).astype(float).rolling(5, min_periods=1).max() > 0
        cross = (C > s20) & (C.shift(1) <= s20.shift(1))
        self.base = (liquid & trend & pull & cross).to_numpy()
        self.rs = rs.to_numpy()
        # הגרסה שנבחרה (low_n=20, בלי RR, בלי כניסה בשני חלקים, עם RS) היא book.signals
        self.live = book.signals(C, H, L, V)[0].to_numpy()
        self.low_n = {n: L.rolling(n, min_periods=n).min().to_numpy() for n in (5, 10, 20)}
        self.hh60 = H.rolling(60, min_periods=60).max().to_numpy()
        self.member = None


def trade(d: BookData, k: int, s: int, n: int, rr: float, scale: bool):
    """אות בסגירת s, כניסה בפתיחת s+1. מחזיר (יום יציאה, תשואה, R, סיכון יחסי) או None."""
    e = s + 1
    if e >= len(d.idx):
        return None
    c0 = d.C[s, k]
    stop = d.low_n[n][s, k] * 0.995
    target = d.hh60[s, k]
    if not (c0 > stop > 0) or math.isnan(target):
        return None
    if rr and (target - c0) < rr * (c0 - stop):
        return None
    entry = d.O[e, k]
    if not (entry > stop):
        return None
    risk = entry - stop
    add_px, j, px = None, e, None
    for j in range(e, len(d.idx)):
        o, l, c = d.O[j, k], d.L[j, k], d.C[j, k]
        if math.isnan(c):
            continue
        if j > e and not math.isnan(o) and o <= stop:
            px = o; break
        if l <= stop:
            px = stop; break
        # סוף היום: הוספה של החצי השני ועדכון הסטופ ליום הבא
        if scale and add_px is None and c >= entry + risk:
            add_px = c
            stop = max(stop, entry)
        nl = d.low_n[n][j, k] * 0.995
        if nl > stop:
            stop = nl
    if px is None:
        while math.isnan(d.C[j, k]) and j > e:
            j -= 1
        px = d.C[j, k]
    r1 = px * (1 - COST) / (entry * (1 + COST)) - 1
    if scale:
        r2 = px * (1 - COST) / (add_px * (1 + COST)) - 1 if add_px else 0.0
        ret = 0.5 * r1 + 0.5 * r2
    else:
        ret = r1
    return j, ret, r1 * entry / risk, risk / entry


def all_trades(d: BookData, n: int, rr: float, scale: bool, use_rs: bool):
    sig = d.base & d.rs if use_rs else d.base
    if d.member is not None:
        sig = sig & d.member
    out, busy = [], np.full(len(d.cols), -1)
    for s in range(200, len(d.idx) - 1):
        if not d.spy_ok[s]:
            continue
        for k in np.flatnonzero(sig[s]):
            if k == d.spy_col or busy[k] >= s:
                continue
            r = trade(d, k, s, n, rr, scale)
            if r is None:
                continue
            busy[k] = r[0]
            out.append((s, k, r[0], r[1], r[2], r[3]))
    return pd.DataFrame(out, columns=["s", "k", "x", "ret", "R", "riskpct"])


def portfolio(d: BookData, t: pd.DataFrame, size=0.05, max_pos=20):
    """גודל קבוע (5% מההון), עד 20 פוזיציות. בסדר עדיפות: חוזק יחסי (תשואת 6 חודשים)."""
    t = t.copy()
    t["score"] = [d.mom[s, k] for s, k in zip(t.s, t.k)]
    by_day = {s: g.sort_values("score", ascending=False) for s, g in t.groupby("s")}
    cash, pos, eq = 1.0, [], []
    start = int(t.s.min())
    for j in range(start, len(d.idx)):
        keep = []
        for p in pos:
            if p["x"] <= j:
                cash += p["amt"] * (1 + p["ret"])
            else:
                keep.append(p)
        pos = keep
        val = cash + sum(p["amt"] * d.C[j, p["k"]] / p["px0"] if d.C[j, p["k"]] == d.C[j, p["k"]]
                         else p["amt"] for p in pos)
        eq.append(val)
        g = by_day.get(j - 1)
        if g is None:
            continue
        held = {p["k"] for p in pos}
        for r in g.itertuples():
            if len(pos) >= max_pos:
                break
            if r.k in held:
                continue
            amt = min(val * size, cash)
            if amt <= val * 0.01:
                break
            cash -= amt
            pos.append({"k": r.k, "x": int(r.x), "ret": r.ret, "amt": amt, "px0": d.O[j, r.k]})
            held.add(r.k)
    return pd.Series(eq, index=d.idx[start:])


def spy_stats(d: BookData):
    s = pd.Series(d.C[:, d.spy_col], index=d.idx).dropna()
    s = s[s.index >= d.idx[200]]
    return pstats(s[s.index < SPLIT]), pstats(s[s.index >= SPLIT])


def grid(d: BookData, label: str):
    rows = []
    for n, rr, scale, use_rs in itertools.product([5, 10, 20], [0, 2, 3], [False, True], [False, True]):
        t = all_trades(d, n, rr, scale, use_rs)
        if len(t) < 30:
            continue
        e = portfolio(d, t)
        ci, ddi, shi = pstats(e[e.index < SPLIT])
        co, ddo, sho = pstats(e[e.index >= SPLIT])
        ins = d.idx[t.s] < SPLIT
        rows.append(dict(universe=label, low_n=n, rr=rr, scale=scale, rs=use_rs, trades=len(t),
                         days=float((t.x - t.s).mean()), win=float((t.ret > 0).mean()),
                         IS_R=t.R[ins].mean(), OOS_R=t.R[~ins].mean(),
                         IS_cagr=ci, IS_dd=ddi, IS_sh=shi, OOS_cagr=co, OOS_dd=ddo, OOS_sh=sho))
        print(label, n, rr, scale, use_rs, len(t), round(ci * 100, 1), round(co * 100, 1), flush=True)
    return rows


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    pd.set_option("display.width", 250)
    d = BookData(CACHE)
    rows = grid(d, "main")
    spy_main = spy_stats(d)
    p = BookData(CACHE / "pit")
    p.member = membership(p, CACHE / "pit")
    rows += grid(p, "pit")
    spy_pit = spy_stats(p)
    G = pd.DataFrame(rows)
    G.to_csv(CACHE / "book_grid.csv", index=False)
    for c in ("IS_cagr", "IS_dd", "OOS_cagr", "OOS_dd", "win"):
        G[c] = (G[c] * 100).round(1)
    print("\nSPY main 2016-20 / 2021-25 (cagr, dd, sharpe):", spy_main)
    print("SPY pit:", spy_pit)
    for u in ("main", "pit"):
        g = G[G.universe == u].sort_values("IS_sh", ascending=False)
        print(f"\n== {u}: לפי שארפ 2016-20")
        print(g.round(3).to_string(index=False))
    json.dump({"spy_main": spy_main, "spy_pit": spy_pit}, open(CACHE / "book_spy.json", "w"))


if __name__ == "__main__":
    main()
