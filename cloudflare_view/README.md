# מסך צפייה ב-Cloudflare Workers

https://view.graham-daily.trade - חשבונות, פוזיציות והוראות, לצפייה בלבד. לא תלוי במחשב הביתי.

- `core.js` - חישובים (זהים ל-`app.py` ול-`swing.py`), כניסה ומכשירים. כל הקריאות לאלפקה הן GET.
- `worker.js` - מעטפת ל-Workers. `page.html` - הדף. `schema.sql` - טבלאות D1 (`graham-view`, חיבור `DB`).
- לשונית השוואה: `/api/compare?acct=` לכל חשבון ו-`/api/compare?since=` לקרנות, בבקשות נפרדות בגלל מגבלת העיבוד לבקשה. זהה ל-`/api/compare` ב-`app.py`, ו-`FUNDS` זהה ל-`spy_sim.py`.
- רשימת מעקב: `/api/watchlist` קורא מ-GitHub את `tech_results.csv` ואת `tech_meta.json` (זמן הסריקה, נכתב ב-`technical.yml`). לא תלוי במחשב.
- מפתחות: כל אחד כמשתנה נפרד ב-Cloudflare (`ALPACA_*`, `TELEGRAM_*`), או כולם בסוד אחד, `APP_ENV`, בפורמט `.env`.
- מכשיר חדש: `/link` בבוט (מהמחשב, `app.py`) שולח קישור לכל מסך. המחשב רושם כאן את גיבוב הקישור ב-`POST /?t=link`, חתום בטוקן של הבוט. הכללים כמו במסך הראשי: רק הקישור האחרון תקף, קישור ישן מסיר מכשיר, 5 ניחושים חוסמים לרבע שעה, ודף ריק למי שלא אושר.
- workers.dev כבוי בכוונה: כללי חומת האש חלים רק על הדומיין.

בדיקה: `python test/rec.py` מקליט תשובות אמיתיות של אלפקה ל-`fx.json` (לא נשמר ב-git), ואז
`python -m http.server 48917 --bind 127.0.0.1` בתיקייה הזאת, `test/preview.html` בדפדפן, ובקונסול
`(await import("./test.js")).run()`. אם משנים את כללי היציאה ב-`app.py`, לעדכן גם את `core.js`.
