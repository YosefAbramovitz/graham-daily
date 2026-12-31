import { handle, envConfig } from "./core.js";
import { alertTick, handleBot, summaryTick } from "./bot.js";
import { minuteTick } from "./flow.js";
import * as trade from "./trade.js";
import PAGE from "./page.html";

const makeDeps = (env, ctx) => ({ trade, db: env.DB, r2: env.HIST, cfg: envConfig(env), now: () => Date.now(), fetch: (...a) => fetch(...a),
  sleep: ms => new Promise(r => setTimeout(r, ms)), later: p => ctx.waitUntil(p) });

export default {
  async fetch(request, env, ctx) {
    const u = new URL(request.url), h = request.headers;
    try {
      const req = { method: request.method, host: u.hostname, secure: u.protocol === "https:", path: u.pathname, query: u.search,
        cookie: h.get("Cookie"), origin: h.get("Origin"), ua: h.get("User-Agent") || "", ip: h.get("CF-Connecting-IP") || "",
        tgSecret: h.get("X-Telegram-Bot-Api-Secret-Token"),
        body: request.method === "POST" ? (await request.text()).slice(0, u.pathname === "/tg" ? 100000 : 2000) : "" };
      const deps = makeDeps(env, ctx), r = await handleBot(req, deps) || await handle(req, deps, PAGE);
      return new Response(r.body, { status: r.status, headers: r.headers });
    } catch (e) {
      console.error(e && e.name);              // בלי פרטים: השגיאה עלולה להכיל כתובת עם טוקן
      return new Response("שגיאה בשרת", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
  },
  async scheduled(event, env, ctx) {
    if (event.cron.startsWith("* ")) {
      try { const r = await minuteTick(makeDeps(env, ctx)); if (!/^(off|closed|sent before)$/.test(r)) console.log("minute:", r); } catch (e) { console.error("minute", e && e.name); }
      return;
    }
    const deps = makeDeps(env, ctx), t = new Date(event.scheduledTime), evening = t.getUTCHours() >= 20;
    try { console.log(evening ? "summary:" : "alerts:", await (evening ? summaryTick(deps) : alertTick(deps, (t.getUTCMinutes() - 40) / 5, t.getUTCHours() >= 15))); }
    catch (e) { console.error(evening ? "summary" : "alerts", e && e.name); }
  },
};
