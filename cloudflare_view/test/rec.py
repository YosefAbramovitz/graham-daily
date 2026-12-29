import sys,json,os
OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),"fx.json")
sys.path.insert(0,os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))); os.chdir(sys.path[0])
import app, swing
from datetime import date,timedelta
app.load_env(); out={"accts":{}, "today":date.today().isoformat()}
real=app.api
for a in app.accounts_available():
    rec={}
    def spy(m,url,**kw):
        assert m=="GET"; r=real(m,url,**kw); p=kw.get("params") or {}
        rec[url.split("/v2/")[1]+"|"+str(p.get("status",""))]=r[1]; return r
    app.api=spy
    app._fills.update(at=0,syms=frozenset(),data={}); app._swing_orders.update(at=0,map={})
    c=app.app.test_client()
    exp=c.get("/api/live?acct="+a, environ_base={"REMOTE_ADDR":"127.0.0.1"}).get_json()
    app.api=real
    with app.using(a):
        rec["orders|all"]=real("GET",app.base()+"/v2/orders",params={"status":"all","limit":500,"direction":"desc","nested":"true"})[1]
    out["accts"][a]={"raw":rec,"expected":exp}
out["exit"]={d.isoformat():swing.exit_date(d).isoformat() for d in (date(2024,1,1)+timedelta(days=3*i) for i in range(500))}
out["hol"]={y:sorted(x.isoformat() for x in swing.nyse_holidays(y)) for y in range(2020,2036)}
json.dump(out,open(OUT,"w"))
print({a:(len(v["expected"].get("rows",[])),len(v["raw"]["orders|all"])) for a,v in out["accts"].items()})
