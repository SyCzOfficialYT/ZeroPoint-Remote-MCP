import importlib.util,json
from pathlib import Path
p=Path(__file__).resolve().parents[1]/"scripts/eve-workflow.py"
spec=importlib.util.spec_from_file_location("workflow",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
steps=[{"kind":"profile","device":"fixture","profile":"whoami"},{"kind":"check","tool":"fixture__status","arguments":{},"field":["ready"],"equals":True}]
target=m.validate(steps);job="a"*32;calls=[];checkpoints=[]
def response(name,v):
 return {"success":v.get("state")!="running","completed":1,"results":[{"name":name,"ok":True,"result":{"content":[{"type":"text","text":json.dumps(v)}]}}]}
def run(plan):
 n=plan[0]["name"];calls.append(n);return response(n,{"id":job,"profile":"whoami","state":"running"})
def read(plan):
 n=plan[0]["name"];calls.append(n)
 return response(n,{"id":job,"profile":"whoami","state":"succeeded","exitCode":0} if n.endswith("read_profile_job") else {"ready":True})
def save(receipt,detail):checkpoints.append(receipt)
s,d,l=m.advance(target,"",save,run,read);assert s=="waiting" and json.loads(l)["job"]==job
assert m.advance(target,checkpoints[0],save,run,read)[0]=="review_required"
s,d,l=m.advance(target,l,save,run,read);assert s=="waiting" and json.loads(l)["index"]==1
s,d,l=m.advance(target,l,save,run,read);assert s=="verified"
assert calls==["fixture__start_profile_job","fixture__read_profile_job","fixture__status"]
assert m.advance(target,l,save,run,read)[0]=="verified" and len(calls)==3
app=m.validate([{"kind":"application","device":"fixture","adapter":"python","script":"fixture.py"}])
native="a"*8+"-aaaa-aaaa-aaaa-"+"a"*12
s,d,l=m.advance(app,"",save,lambda p:response(p[0]["name"],{"id":native,"state":"running"}),read)
assert s=="waiting"
assert m.advance(app,l,save,run,lambda p:response(p[0]["name"],{"id":native,"state":"exited","code":0}))[0]=="verified"
assert m.advance(app,l,save,run,lambda p:response(p[0]["name"],{"id":native,"state":"failed","code":1}))[0]=="review_required"
print("[PASS] Workflow durable dispatch, job reconciliation, check condition, native exit and no replay")

before=len(calls)
assert m.advance(target,"",save,run,read,catalog=lambda:[])[0]=="review_required"
assert len(calls)==before
m.preflight(steps,[{"name":"fixture__start_profile_job","readOnly":False},{"name":"fixture__read_profile_job","readOnly":True},{"name":"fixture__status","readOnly":True}])
print("[PASS] Whole-workflow permission preflight rejects missing tools before first dispatch")

import hashlib
data=b"artifact fixture"
a={"kind":"artifact","device":"fixture","filename":"result.bin","bytes":len(data),"sha256":hashlib.sha256(data).hexdigest()}
target=m.validate([a])
def artifact(plan):
 assert plan==[{"name":"fixture__binary_info","arguments":{"filename":"result.bin"}}]
 return response(plan[0]["name"],{"filename":"result.bin","bytes":len(data),"sha256":a["sha256"]})
s,d,l=m.advance(target,"",save,run,artifact)
assert s=="verified" and json.loads(l)["evidence"][0]["sha256"]==a["sha256"]
assert m.advance(target,"",save,run,lambda p:response(p[0]["name"],{"filename":"result.bin","bytes":len(data),"sha256":"0"*64}))[0]=="review_required"
print("[PASS] Artifact size and SHA-256 verification; mismatches stop workflow")

pinned=m.validate([{"kind":"application","device":"fixture","adapter":"python","script":"x.py","script_sha256":"a"*64,"script_bytes":3}])
before=len(calls)
assert m.advance(pinned,"",save,run,lambda p:response(p[0]["name"],{"filename":"x.py","bytes":3,"sha256":"b"*64}))[0]=="review_required"
assert len(calls)==before
def broken(_):raise TimeoutError("fixture")
s,d,l=m.advance(target,"",save,run,broken)
assert s=="waiting" and json.loads(l)["retries"]==1
s,d,l=m.advance(target,l,save,run,broken)
assert s=="waiting" and json.loads(l)["retries"]==2
assert m.advance(target,l,save,run,broken)[0]=="review_required"
print("[PASS] Script pin blocks changed script; read-only retries bounded to two")
