import * as C from "../core.js";
export const fx = await (await fetch("fx.json")).json();
const PAGE = await (await fetch("../page.html")).text();
export const cfg = {TELEGRAM_BOT_TOKEN:"tg", TELEGRAM_CHAT_ID:"1"};
for (const a of Object.keys(fx.accts)) { cfg[`ALPACA_${a.toUpperCase()}_KEY_ID`]=a; cfg[`ALPACA_${a.toUpperCase()}_SECRET_KEY`]="s"; }
export const calls=[]; export const sent=[];
export async function mockFetch(url,o={}){
  calls.push([o.method||"GET",url]); const ok=b=>({ok:true,status:200,json:async()=>structuredClone(b),text:async()=>"ticker,entry_date\n"});
  if(url.includes("telegram")){sent.push(JSON.parse(o.body).text);return ok({});}
  if(url.includes("githubusercontent")) return ok("");
  const raw=fx.accts[o.headers["APCA-API-KEY-ID"]].raw,u=new URL(url); const k=u.pathname.replace("/v2/","")+"|"+(u.searchParams.get("status")||"");
  if(!(k in raw)) return {ok:false,status:404}; return ok(raw[k]);
}
function DB(){ const devices=[],links=[]; return {devices,links,prepare(sql){let a=[];const ch=n=>({meta:{changes:n}});return{bind(...x){a=x;return this},
  async first(){return devices.find(d=>d.id===a[0])||null}, async all(){return{results:[...devices]}},
  async run(){
    if(sql.startsWith("INSERT INTO links")){ if(links.filter(l=>l.created>a[2]).length>=a[3])return ch(0); links.push({id:a[0],created:a[1],used:0});return ch(1);}
    if(sql.startsWith("DELETE FROM links"))return ch(0);
    if(sql.startsWith("UPDATE links")){const l=links.find(l=>l.id===a[0]&&!l.used&&l.created>a[1]);if(l)l.used=1;return ch(l?1:0);}
    if(sql.startsWith("INSERT INTO devices")){devices.push({id:a[0],name:a[1],ip:a[2],first_seen:a[3],last_seen:a[4]});return ch(1);}
    if(sql.startsWith("UPDATE devices"))return ch(1);
    if(sql.startsWith("DELETE FROM devices")){const i=devices.findIndex(d=>d.id.slice(0,16)===a[0]);if(i>=0)devices.splice(i,1);return ch(+(i>=0));}
    throw Error(sql)}}}}}
export async function run(){
  const bad=[]; let n=0; const eq=(m,a,b)=>{n++;const same=typeof a==="number"&&typeof b==="number"?Math.abs(a-b)<0.0101:JSON.stringify(a??null)===JSON.stringify(b??null);if(!same)bad.push([m,a,b]);};
  for(const [d,e] of Object.entries(fx.exit)) eq("exit "+d,C.exitDate(d),e);
  for(const [y,h] of Object.entries(fx.hol)) eq("hol "+y,[...C.holidays(+y)].sort(),h);
  const now0=Date.parse(fx.today+"T12:00:00Z"); let t=now0; const accts=C.accounts(cfg);
  for(const a of accts){ const g=await C.view({fetch:mockFetch,now:()=>t},accts,a.id),x=fx.accts[a.id].expected;
    eq(a.id+" n",g.rows.length,x.rows.length); eq(a.id+" pending",g.pending.length,x.pending.length);
    for(const k in x.totals)eq(a.id+" total "+k,g.totals[k],x.totals[k]); for(const k in x.account)eq(a.id+" acct "+k,g.account[k],x.account[k]);
    for(const r of x.rows){const m=g.rows.find(q=>q.ticker===r.ticker)||{};for(const k of Object.keys(m))eq(`${a.id} ${r.ticker} ${k}`,m[k],r[k]);}
    for(const p of x.pending){const m=g.pending.find(q=>q.ticker===p.ticker&&q.submitted_at===p.submitted_at)||{};for(const k of ["qty","target","stop","limit_price","status"])eq(`${a.id} pend ${k}`,m[k],p[k]);} }
  eq("alpaca GET only",calls.filter(c=>c[0]!=="GET"),[]);
  eq("separate vars",C.envConfig({DB:{},TELEGRAM_CHAT_ID:" 5 ",OTHER:"x"}),{TELEGRAM_CHAT_ID:"5"});
  eq("APP_ENV wins",C.envConfig({TELEGRAM_CHAT_ID:"5",APP_ENV:"TELEGRAM_CHAT_ID=6"}),{TELEGRAM_CHAT_ID:"6"});
  const db=DB(),deps={db,cfg,now:()=>t,fetch:mockFetch};
  const go=(method,path,query="",x={})=>C.handle({method,path,query,host:C.HOST,cookie:"",origin:method==="POST"?"https://"+C.HOST:null,ua:"Android Chrome",ip:"1.1.1.1",body:"",...x},deps,PAGE);
  eq("other host",(await go("GET","/","",{host:"x.workers.dev"})).status,404);
  for(const p of ["/api/view","/api/devices","/api/compare","/api/watchlist"])eq("401 "+p,(await go("GET",p)).status,401);
  eq("remove 401",(await go("POST","/api/devices/remove")).status,401);
  eq("home redirect",(await go("GET","/")).headers.Location,"/?t=");
  eq("foreign origin",(await go("POST","/","?t=request",{origin:"https://evil.example"})).status,403);
  eq("no origin",(await go("POST","/","?t=request",{origin:null})).status,403);
  eq("referrer policy",(await go("GET","/","?t=")).headers["Referrer-Policy"],"same-origin");
  eq("bad tok",(await go("GET","/","?t="+"a".repeat(64))).status,401);
  eq("request",(await go("POST","/","?t=request")).status,200);
  const tok=sent[0].match(/\?t=([0-9a-f]{64})/)[1]; eq("stored hashed",db.links[0].id===tok,false);
  const r=await go("GET","/","?t="+tok); eq("approve",r.status,302); const ck=r.headers["Set-Cookie"]; eq("flags",/HttpOnly; Secure; SameSite=Lax/.test(ck),true);
  const c={cookie:"a=b; "+ck.split(";")[0]}; eq("reuse",(await go("GET","/","?t="+tok)).status,401);
  eq("cookie stored hashed",ck.includes(db.devices[0].id),false);
  const h=await go("GET","/","",c); eq("page",h.status,200); eq("nonce",h.headers["Content-Security-Policy"].includes(h.body.match(/nonce="([0-9a-f]+)"/)[1]),true);
  eq("view",(await go("GET","/api/view","?acct=swing",c)).status,200); eq("fake cookie",(await go("GET","/api/view","",{cookie:"gd_device="+"b".repeat(64)})).status,401);
  for(const p of ["/api/order","/api/cancel","/api/swing/close"])eq("no "+p,(await go("POST",p,"",c)).status,404);
  await go("POST","/","?t=request"); await go("POST","/","?t=request"); eq("rate",(await go("POST","/","?t=request")).status,429);
  const tok2=sent[1].match(/t=([0-9a-f]{64})/)[1]; t+=11*6e4; eq("expired",(await go("GET","/","?t="+tok2)).status,401); eq("after window",(await go("POST","/","?t=request")).status,200);
  const j=JSON.parse((await go("GET","/api/devices","",c)).body); eq("devices",j.rows.length,1);
  eq("removed",(await go("POST","/api/devices/remove","",{...c,body:JSON.stringify({id:j.rows[0].id})})).status,200); eq("locked out",(await go("GET","/api/view","",c)).status,401);
  return {checks:n,bad:bad.slice(0,20),badCount:bad.length};
}
