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

detail=m.result_summary([{"name":"cachyos-admin__telemetry","result":{"content":[{"type":"text","text":json.dumps({"memoryTotal":16*2**30,"memoryFree":7*2**30,"cpuPercent":42.5})}]}},{"name":"cachyos-admin__system_process_list","result":{"content":[{"type":"text","text":json.dumps({"total":4,"processes":[{"pid":1,"name":"systemd"}]})}]}}])
assert "7.00 GiB frei" in detail and "42.5 %" in detail and "systemd (PID 1)" in detail
assert m.result_summary([{"name":"fixture__run_profile","result":{"content":[{"type":"text","text":json.dumps({"stdout":"secret fixture"})}]}}])==""
print("[PASS] Diagnostic result summary contains verified values, excludes raw profile output")
