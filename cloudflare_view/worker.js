import { handle, parseEnv } from "./core.js";
import PAGE from "./page.html";

export default {
  async fetch(request, env) {
    const u = new URL(request.url), h = request.headers;
    try {
      const r = await handle({ method: request.method, host: u.hostname, path: u.pathname, query: u.search,
        cookie: h.get("Cookie"), origin: h.get("Origin"), ua: h.get("User-Agent") || "", ip: h.get("CF-Connecting-IP") || "",
        body: request.method === "POST" ? (await request.text()).slice(0, 2000) : "" },
      { db: env.DB, cfg: parseEnv(env.APP_ENV), now: () => Date.now(), fetch: (...a) => fetch(...a) }, PAGE);
      return new Response(r.body, { status: r.status, headers: r.headers });
    } catch (e) {
      console.error(e && e.name);              // בלי פרטים: השגיאה עלולה להכיל כתובת עם טוקן
      return new Response("שגיאה בשרת", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }
  },
};
