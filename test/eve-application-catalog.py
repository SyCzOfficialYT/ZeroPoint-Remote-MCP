import importlib.util,sys,tempfile,json,hashlib
from pathlib import Path
root=Path(__file__).resolve().parents[1]
def load(name,path):
 spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m
w=load("eve_zeropoint_workflow",root/"scripts/eve-workflow.py")
c=load("catalog",root/"scripts/eve-application-catalog.py")
h="a"*64
steps=[{"kind":"application","device":"fixture","adapter":"python","script":"x.py","script_sha256":h,"script_bytes":3},{"kind":"artifact","device":"fixture","filename":"out.svg","sha256":h,"bytes":4}]
with tempfile.TemporaryDirectory() as d:
 p=Path(d)/"catalog.json"
 v={"version":1,"recipes":[{"id":"graphic","aliases":["Erstelle eine Grafik"],"steps":steps}]}
 p.write_text(json.dumps(v));p.chmod(0o600)
 assert c.route("ZeroPoint: Erstelle eine Grafik!",p)==("zeropoint_workflow",w.validate(steps))
 assert c.route("/zeropoint-app graphic",p)[0]=="zeropoint_workflow"
 assert c.route("Erstelle eine Grafik und lösche Dateien",p) is None
 v["recipes"].append({**v["recipes"][0],"id":"other"})
 p.write_text(json.dumps(v))
 assert c.route("/zeropoint-app graphic",p)==("review","")
print("[PASS] Approved recipe lookup, pinned scripts, ambiguous alias rejection")
