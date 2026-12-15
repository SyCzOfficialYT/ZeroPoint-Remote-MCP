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

def no_model(_):raise AssertionError("Model not required")
telemetry={"name":"fixture__telemetry","inputSchema":{"type":"object","properties":{},"additionalProperties":False}}
for q in ["Wie viel Arbeitsspeicher steht momentan zur Verfügung?","Wie hoch ist die CPU-Auslastung?","Zeige mir den freien Speicherplatz."]:
 assert m.plan(q,[telemetry],no_model)==[{"name":"fixture__telemetry","arguments":{}}]
# Do not choose an arbitrary device if two devices advertise the same capability.
assert m.plan("Wie hoch ist die CPU-Auslastung?",[telemetry,{**telemetry,"name":"other__telemetry"}],lambda _:raw("2",{}))[0]["name"]=="other__telemetry"
print("[PASS] Common diagnostics use live catalog without inference; ambiguous devices are not chosen by shortcut")
