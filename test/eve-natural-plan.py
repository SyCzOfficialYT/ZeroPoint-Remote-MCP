import importlib.util,json
from pathlib import Path
p=Path(__file__).resolve().parents[1]/"scripts/eve-natural-plan.py"
spec=importlib.util.spec_from_file_location("planner",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
tool={"name":"fixture__system_process_list","description":"List processes","inputSchema":{"type":"object","properties":{"limit":{"type":"integer","minimum":1,"maximum":200}},"additionalProperties":False}}
def raw(name="1",args=None):
 return json.dumps({"steps":[{"id":name,"arguments":args if args is not None else {"limit":3}}]})
assert m.plan("List three processes",[tool],lambda _:raw())[0]["arguments"]["limit"]==3
for invalid in [raw("fixture__terminal_execute"),raw(args={"limit":201}),raw(args={"extra":1}),"not JSON"]:
 try:m.plan("Inspect",[tool],lambda _:invalid)
 except Exception:pass
 else:raise AssertionError("Invalid proposal accepted")
print("[PASS] Natural planning validates exact current catalog and arguments")

assert m.plan("Zeige mir drei laufende Prozesse.",[tool],lambda _:(_ for _ in ()).throw(AssertionError("Model not needed")))[0]["arguments"]["limit"]==3
print("[PASS] Direct diagnostic route avoids model latency")
