import importlib.util,sys,tempfile,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
def load(name,path):
 spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m
w=load("eve_zeropoint_workflow",root/"scripts/eve-workflow.py")
c=load("catalog",root/"scripts/eve-application-catalog.py")
h="a"*64
def recipe(rid,alias):
 return {"id":rid,"aliases":[alias],"steps":[{"kind":"application","device":"fixture","adapter":"python","script":rid+".py","script_sha256":h,"script_bytes":3},{"kind":"artifact","device":"fixture","filename":rid+".png","sha256":h,"bytes":4}]}
with tempfile.TemporaryDirectory() as d:
 p=Path(d)/"catalog.json";p.write_text(json.dumps({"version":1,"recipes":[recipe("draw","Erstelle eine Grafik"),recipe("export","Exportiere die Grafik")]}));p.chmod(0o600)
 assert c.route("ZeroPoint-Anwendung: Bitte visualisieren",p)==("zeropoint_app_plan","Bitte visualisieren")
 result=c.plan("Visualisiere und exportiere",p,lambda _: '{"recipes":["draw","export"]}')
 assert len(json.loads(result))==4
 for bad in ['{"recipes":["unknown"]}','{"recipes":["draw","draw"]}','{"recipes":["draw"],"command":"extra"}','{"recipes":[]}','invalid']:
  try:c.plan("Visualisiere",p,lambda _:bad)
  except ValueError:pass
  else:raise AssertionError("Invalid model selection accepted")
 assert len(json.loads(c.plan("Erstelle eine Grafik und danach Exportiere die Grafik",p,lambda _:(_ for _ in ()).throw(AssertionError("Model not needed")))))==4
print("[PASS] Model recipe selection, ordered composition, rejection of unknown recipes and extra commands")
