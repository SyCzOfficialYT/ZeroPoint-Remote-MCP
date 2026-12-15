import importlib.util
from pathlib import Path
p=Path(__file__).resolve().parents[1]/"scripts/eve-work-route.py"
spec=importlib.util.spec_from_file_location("route",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
kind,target=m.route("Prüfe CachyOS über ZeroPoint")
assert kind=="zeropoint_plan"
import json
plan=json.loads(target)
assert len(plan)==2
assert m.route("/zeropoint invalid")==("review","")
assert m.route("Lösche alle Dateien") is None
def success(steps):
 return {"success":True,"completed":len(steps),"results":[{"name":s["name"],"ok":True,"pending":False} for s in steps]}
assert m.run(target,success)[0]=="verified"
assert m.run(target,lambda _:{"success":True,"completed":2,"results":[]})[0]=="review_required"
assert m.run(target,lambda _:{"success":False,"completed":1,"pending":True})[0]=="review_required"
print("[PASS] Eve work routing, exact completion receipts and unknown outcome handling")

job="a"*32
start=[{"name":"cachyos-admin__start_profile_job","arguments":{"profile":"whoami"}}]
target=m.validate(start)
def receipt(state,exitcode=None):
 return {"id":job,"profile":"whoami","state":state,"exitCode":exitcode}
def response(name,value,pending=False):
 return {"success":not pending,"completed":1,"pending":pending,"results":[{"name":name,"ok":True,"pending":pending,"result":{"content":[{"type":"text","text":json.dumps(value)}]}}]}
state,detail,linked=m.run(target,lambda _:response(start[0]["name"],receipt("running"),True))
assert state=="waiting"
assert m.reconcile(linked,lambda _:response("cachyos-admin__read_profile_job",receipt("succeeded",0)))[0]=="verified"
assert m.reconcile(linked,lambda _:response("cachyos-admin__read_profile_job",receipt("failed",1)))[0]=="review_required"
print("[PASS] Pending profile receipt reconciled without replay")

assert m.route("ZeroPoint: Zeige drei Prozesse")==("zeropoint_natural","Zeige drei Prozesse")
assert m.run_natural("fixture",lambda _:plan,success)[0]=="verified"
def invalid(_):raise ValueError("fixture")
assert m.run_natural("fixture",invalid,lambda _: (_ for _ in ()).throw(AssertionError("unexpected execution")))[0]=="review_required"
print("[PASS] Natural work route requires a valid plan before execution")
