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
function DB(){ const devices=[],links=[],failures=[]; return {devices,links,failures,prepare(sql){let a=[];const ch=n=>({meta:{changes:n}});const newest=()=>[...links].sort((x,y)=>y.created-x.created);
  const drop=(l,f)=>{const n=l.length,k=l.filter(x=>!f(x));l.splice(0,n,...k);return ch(n-k.length);};
  return{bind(...x){a=x;return this}, async all(){return{results:[...devices]}},
  async first(){
    if(sql.includes("FROM failures"))return{n:failures.filter(x=>x.ip===a[0]).length};
    if(sql.includes("FROM links WHERE used = 2"))return newest().find(l=>l.used===2)||null;
    if(sql.includes("FROM links WHERE id"))return links.find(l=>l.id===a[0])||null;
    return devices.find(d=>d.id===a[0])||null;},
  async run(){
    if(sql.startsWith("INSERT INTO failures")){failures.push({ip:a[0],at:a[1]});return ch(1);}
    if(sql.startsWith("DELETE FROM failures"))return drop(failures,x=>x.at<a[0]);
    if(sql.startsWith("INSERT OR IGNORE INTO links")){if(links.some(l=>l.id===a[0]))return ch(0);links.push({id:a[0],created:a[1],used:2});return ch(1);}
    if(sql.startsWith("DELETE FROM links")){const keep=newest().slice(0,a[0]);return drop(links,x=>!keep.includes(x));}
    if(sql.startsWith("INSERT INTO devices")){devices.push({id:a[0],name:a[1],ip:a[2],first_seen:a[3],last_seen:a[4]});return ch(1);}
    if(sql.startsWith("UPDATE devices"))return ch(1);
    if(sql.startsWith("DELETE FROM devices"))return drop(devices,d=>sql.includes("substr")?d.id.slice(0,16)===a[0]:d.id===a[0]);
    throw Error(sql)}}}}}
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function signed(tok,at,secret="tg"){const e=new TextEncoder(),hash=await C.sha(tok),k=await crypto.subtle.importKey("raw",e.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return JSON.stringify({hash,at,sig:hex(await crypto.subtle.sign("HMAC",k,e.encode(`gd-view-link|${at}|${hash}`)))});}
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
  const db=DB(),deps={db,cfg,trade:{getState:async()=>"cloud"},now:()=>t,fetch:mockFetch};
  const go=(method,path,query="",x={})=>C.handle({method,path,query,host:C.HOST,cookie:"",origin:method==="POST"?"https://"+C.HOST:null,ua:"Android Chrome",ip:"1.1.1.1",body:"",...x},deps,PAGE);
  eq("other host",(await go("GET","/","",{host:"x.workers.dev"})).status,404);
  for(const p of ["/api/view","/api/devices","/api/compare","/api/watchlist"])eq("401 "+p,(await go("GET",p)).status,401);
  eq("remove 401",(await go("POST","/api/devices/remove")).status,401);
  const isBlank=r=>r.body==="<!doctype html><title></title>";
  { const r=await go("GET","/"); eq("home blank",[r.status,isBlank(r)],[401,true]); }
  eq("foreign origin",(await go("POST","/api/devices/remove","",{origin:"https://evil.example"})).status,403);
  eq("no form",[(await go("POST","/","?t=request")).status,sent.length],[401,0]);
  const reg=(body,x={})=>go("POST","/","?t=link",{origin:null,body,...x}), ip=n=>({ip:"9.9.9."+n});
  eq("bad sig",(await reg(await signed("x",t,"wrong"),ip(1))).status,401); eq("old sig",(await reg(await signed("x",t-6*6e4),ip(1))).status,401);
  eq("junk",(await reg("{",ip(1))).status,401); eq("nothing registered",db.links.length,0);
  eq("any token before first link",(await go("GET","/","?t=x",ip(2))).status,401);
  const b1=await signed("tok1",t); eq("register",(await reg(b1)).status,200); eq("only hash stored",JSON.stringify(db.links).includes("tok1"),false);
  const r=await go("GET","/","?t=tok1"); eq("approve",[r.status,r.headers.Location],[302,"/"]); const ck=r.headers["Set-Cookie"]; eq("flags",/HttpOnly; Secure; SameSite=Lax/.test(ck),true);
  eq("same link, second device",(await go("GET","/","?t=tok1")).status,302); eq("two devices",db.devices.length,2); db.devices.pop();
  eq("referrer policy",r.headers["Referrer-Policy"],"same-origin");
  const c={cookie:"a=b; "+ck.split(";")[0]}; eq("approved, same link",[(await go("GET","/","?t=tok1",c)).status,db.devices.length],[302,1]);
  eq("cookie stored hashed",ck.includes(db.devices[0].id),false);
  const h=await go("GET","/","",c); eq("page",h.status,200); eq("nonce",h.headers["Content-Security-Policy"].includes(h.body.match(/nonce="([0-9a-f]+)"/)[1]),true);
  eq("view",(await go("GET","/api/view","?acct=swing",c)).status,200); eq("fake cookie",(await go("GET","/api/view","",{cookie:"gd_device="+"b".repeat(64)})).status,401);
  for(const p of ["/api/order","/api/cancel","/api/swing/close"])eq("no "+p,(await go("POST",p,"",c)).status,404);
  t+=1000; await reg(await signed("tok2",t)); await reg(b1); eq("replay does not revive",(await go("GET","/","?t=tok1")).status,401);
  eq("still approved",(await go("GET","/api/devices","",c)).status,200);
  { const o=await go("GET","/","?t=tok1",c); eq("old link removes device",[o.status,isBlank(o),/Max-Age=0/.test(o.headers["Set-Cookie"]),db.devices.length],[401,true,true,0]); }
  for(let i=0;i<7;i++) await go("GET","/","?t=tok1",ip(3)); eq("old link is not a guess",(await go("GET","/","?t=tok2",ip(3))).status,302); db.devices.length=0;
  for(let i=0;i<5;i++) eq("guess",(await go("GET","/","?t=nope",ip(4))).status,401);
  eq("locked",(await go("GET","/","?t=tok2",ip(4))).status,429); t+=16*6e4; { const o=await go("GET","/","?t=tok2",ip(4)); eq("unlocked",o.status,302); c.cookie=o.headers["Set-Cookie"].split(";")[0]; }
  eq("http blocked",[(await go("GET","/","?t=tok2",{...ip(5),secure:false})).status,(await go("GET","/","",{...c,secure:false})).status,(await go("GET","/","",{...c,secure:true})).status],[403,403,200]);
  const j=JSON.parse((await go("GET","/api/devices","",c)).body); eq("devices",j.rows.length,1);
  eq("removed",(await go("POST","/api/devices/remove","",{...c,body:JSON.stringify({id:j.rows[0].id})})).status,200); eq("locked out",(await go("GET","/api/view","",c)).status,401);
  return {checks:n,bad:bad.slice(0,20),badCount:bad.length};
}
