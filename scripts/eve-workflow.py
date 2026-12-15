"""Persistent explicit application workflows. Each dispatch is checkpointed before sending."""
import hashlib
import json
import re

DEVICE=re.compile(r"[a-z][a-z0-9-]{0,23}\Z")
NAME=re.compile(r"[a-z][a-z0-9_-]{0,31}\Z")
TOOL=re.compile(r"[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}\Z")
PROFILE_ID=re.compile(r"[a-f0-9]{32}\Z")
NATIVE_ID=re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\Z")
def encode(v):
    return json.dumps(v,ensure_ascii=False,sort_keys=True,separators=(",",":"),allow_nan=False)
def validate(steps):
    if not isinstance(steps,list) or not 1<=len(steps)<=16:raise ValueError("Invalid workflow length")
    for s in steps:
        if not isinstance(s,dict):raise ValueError("Invalid step")
        kind=s.get("kind")
        if kind=="profile":
            if set(s)!={"kind","device","profile"} or not isinstance(s["profile"],str) or not NAME.fullmatch(s["profile"]):raise ValueError("Invalid profile")
        elif kind=="application":
            if set(s)-{"kind","device","adapter","script","timeout_ms","script_sha256","script_bytes"} or not {"kind","device","adapter","script"}<=set(s) or not isinstance(s["adapter"],str) or not NAME.fullmatch(s["adapter"]) or not isinstance(s["script"],str) or not 1<=len(s["script"])<=512:raise ValueError("Invalid application")
            if "script_sha256" in s or "script_bytes" in s:
                if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}",s["script"]) or not isinstance(s.get("script_sha256"),str) or not re.fullmatch(r"[a-f0-9]{64}",s["script_sha256"]) or type(s.get("script_bytes")) is not int or not 1<=s["script_bytes"]<=4*1024*1024:
                    raise ValueError("Invalid script pin")
            if "timeout_ms" in s and (type(s["timeout_ms"]) is not int or not 1000<=s["timeout_ms"]<=86400000):raise ValueError("Invalid timeout")
        elif kind=="artifact":
            if set(s)!={"kind","device","filename","sha256","bytes"} or not isinstance(s["filename"],str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}",s["filename"]) or not isinstance(s["sha256"],str) or not re.fullmatch(r"[a-f0-9]{64}",s["sha256"]) or type(s["bytes"]) is not int or not 1<=s["bytes"]<=4*1024*1024:
                raise ValueError("Invalid expected artifact")
        elif kind=="check":
            if set(s)!={"kind","tool","arguments","field","equals"} or not isinstance(s["tool"],str) or not TOOL.fullmatch(s["tool"]) or not isinstance(s["arguments"],dict):raise ValueError("Invalid check")
            if not isinstance(s["field"],list) or not 1<=len(s["field"])<=8 or not all(isinstance(k,str) and 1<=len(k)<=80 for k in s["field"]):raise ValueError("Invalid result field")
            if type(s["equals"]) not in (str,int,float,bool,type(None)):raise ValueError("Expected scalar")
        else:raise ValueError("Unknown workflow step")
        if kind!="check" and (not isinstance(s["device"],str) or not DEVICE.fullmatch(s["device"])):raise ValueError("Invalid device")
    raw=encode(steps)
    if len(raw.encode())>16000:raise ValueError("Workflow exceeds size limit")
    return raw
def route(text):
    m=re.match(r"^(?:eve[, ]+)?/zeropoint-workflow\s+",text.strip(),re.I)
    if not m:return None
    try:return "zeropoint_workflow",validate(json.loads(text.strip()[m.end():]))
    except (ValueError,TypeError,RecursionError):return "review",""
def result_value(result,name):
    try:
        if result["completed"]!=1 or len(result["results"])!=1:raise ValueError("Missing receipt")
        row=result["results"][0]
        if row["name"]!=name or row["result"].get("isError"):raise ValueError("Wrong tool receipt")
        content=row["result"]["content"]
        if len(content)!=1 or content[0]["type"]!="text":raise ValueError("Expected JSON")
        v=json.loads(content[0]["text"])
        if not isinstance(v,dict):raise ValueError("Invalid response")
        return v,row
    except (KeyError,TypeError,IndexError,ValueError) as e:
        raise TimeoutError("Result unavailable or unconfirmed") from e
def preflight(steps,catalog):
    names={t["name"]:t for t in catalog if isinstance(t,dict) and isinstance(t.get("name"),str)}
    for step in steps:
        kind=step["kind"]
        if kind=="check":
            required=[(step["tool"],True)]
        elif kind=="artifact":
            required=[(step["device"]+"__binary_info",True)]
        elif kind=="profile":
            required=[(step["device"]+"__start_profile_job",False),(step["device"]+"__read_profile_job",True)]
        else:
            required=[(step["device"]+"__application_script_start",False),(step["device"]+"__native_job_status",True)]
        if kind=="application" and "script_sha256" in step:
            required.append((step["device"]+"__binary_info",True))
        for name,reading in required:
            if name not in names or (reading and names[name].get("readOnly") is not True):
                raise ValueError("Workflow tool unavailable or not authorized: "+name)

def advance(target,linked,checkpoint,executor=None,readonly=None,catalog=None):
    """Advance at most one dispatch or poll. checkpoint must durably commit before returning."""
    steps=json.loads(target);canonical=validate(steps)
    digest=hashlib.sha256(canonical.encode()).hexdigest()
    state=json.loads(linked) if linked else {"digest":digest,"index":0,"phase":"ready"}
    if not isinstance(state,dict) or state.get("digest")!=digest or type(state.get("index")) is not int or not 0<=state["index"]<=len(steps):raise ValueError("Invalid workflow receipt")
    i=state["index"];phase=state.get("phase")
    if phase not in ("ready","dispatching","polling"):raise ValueError("Invalid phase")
    def outcome(status,detail,receipt=state):
        return status,f"ZeroPoint-Workflow: {i}/{len(steps)} bestätigt. {detail}",encode(receipt)
    if phase=="dispatching":
        if i<len(steps) and steps[i]["kind"] in ("check","artifact") and state.get("retries",0)<2:
            return outcome("waiting","Lesende Prüfung wird nach Unterbrechung wiederholt.",{**state,"phase":"ready","retries":state.get("retries",0)+1})
        return outcome("review_required","Unterbrochener Aufruf ohne bestätigte Job-ID; keine Wiederholung.")
    if i==len(steps):
        if phase!="ready":raise ValueError("Invalid completed state")
        return outcome("verified","Alle Schritte bestätigt.")
    s=steps[i];kind=s["kind"]
    if executor is None or readonly is None:
        from eve_zeropoint import execute,execute_readonly,discover_workflow
        if catalog is None:catalog=discover_workflow
        executor=executor or execute;readonly=readonly or execute_readonly
    if not linked and catalog is not None:
        try:preflight(steps,catalog())
        except Exception:return outcome("review_required","Werkzeugvorprüfung fehlgeschlagen; nichts gestartet.")
    evidence=state.get("evidence",[])
    if not isinstance(evidence,list) or len(evidence)>i or len(encode(evidence))>8192:raise ValueError("Invalid evidence")
    def done(proof=None):
        next_state={"digest":digest,"index":i+1,"phase":"ready","evidence":evidence+([{"step":i+1,**proof}] if proof else [])}
        return ("verified" if i+1==len(steps) else "waiting",f"ZeroPoint-Workflow: {i+1}/{len(steps)} bestätigt.",encode(next_state))
    if phase=="polling":
        job=state.get("job")
        if kind=="profile":
            if not isinstance(job,str) or not PROFILE_ID.fullmatch(job):raise ValueError("Invalid profile receipt")
            name=s["device"]+"__read_profile_job";args={"id":job,"offset":0}
        elif kind=="application":
            if not isinstance(job,str) or not NATIVE_ID.fullmatch(job):raise ValueError("Invalid native receipt")
            name=s["device"]+"__native_job_status";args={"id":job}
        else:raise ValueError("Unexpected polling phase")
        v,row=result_value(readonly([{"name":name,"arguments":args}]),name)
        if v.get("id")!=job or (kind=="profile" and v.get("profile")!=s["profile"]):raise ValueError("Receipt identity mismatch")
        if v.get("state") in ("running","cancelling","stopping"):return outcome("waiting",f"Schritt {i+1} läuft.")
        if (kind=="profile" and v.get("state")=="succeeded" and type(v.get("exitCode")) is int and v["exitCode"]==0) or (kind=="application" and v.get("state")=="exited" and type(v.get("code")) is int and v["code"]==0):
            return done({"kind":kind,"job":job,"exitCode":0})
        return outcome("review_required",f"Schritt {i+1} nicht erfolgreich beendet.")
    if kind=="artifact":name=s["device"]+"__binary_info";args={"filename":s["filename"]}
    elif kind=="check":name=s["tool"];args=s["arguments"]
    elif kind=="profile":name=s["device"]+"__start_profile_job";args={"profile":s["profile"]}
    else:name=s["device"]+"__application_script_start";args={k:s[k] for k in ("adapter","script","timeout_ms") if k in s}
    if kind=="application" and "script_sha256" in s:
        info=s["device"]+"__binary_info"
        try:
            r=readonly([{"name":info,"arguments":{"filename":s["script"]}}])
            v,row=result_value(r,info)
        except Exception:
            return outcome("review_required","Skriptintegrität nicht bestätigt; nichts gestartet.")
        if r.get("success") is not True or row.get("ok") is not True or v.get("filename")!=s["script"] or v.get("sha256")!=s["script_sha256"] or v.get("bytes")!=s["script_bytes"]:
            return outcome("review_required","Skript wurde verändert; nichts gestartet.")
    dispatch={"digest":digest,"index":i,"phase":"dispatching","evidence":evidence,"retries":state.get("retries",0)}
    checkpoint(encode(dispatch),f"ZeroPoint-Workflow: Schritt {i+1}/{len(steps)} wird aufgerufen.")
    try:
        r=(readonly if kind in ("check","artifact") else executor)([{"name":name,"arguments":args}])
        v,row=result_value(r,name)
    except Exception:
        if kind in ("check","artifact") and dispatch["retries"]<2:
            return outcome("waiting","Lesende Prüfung vorübergehend nicht bestätigt; erneute Abfrage.",{**dispatch,"phase":"ready","retries":dispatch["retries"]+1})
        return outcome("review_required","Aufruf nicht bestätigt; kein automatischer Neustart.",dispatch)
    if kind=="artifact":
        if r.get("success") is True and row.get("ok") is True and v.get("filename")==s["filename"] and type(v.get("bytes")) is int and v["bytes"]==s["bytes"] and v.get("sha256")==s["sha256"]:
            return done({"kind":"artifact","filename":s["filename"],"sha256":v["sha256"],"bytes":v["bytes"]})
        return outcome("review_required","Artefaktgröße oder SHA-256 stimmt nicht überein.",dispatch)
    if kind=="check":
        try:
            actual=v
            for key in s["field"]:actual=actual[key]
            if r.get("success") is True and row.get("ok") is True and type(actual)==type(s["equals"]) and actual==s["equals"]:return done({"kind":"check","tool":name,"matched":True})
        except (KeyError,TypeError):pass
        return outcome("review_required",f"Prüfbedingung in Schritt {i+1} nicht erfüllt.",dispatch)
    job=v.get("id")
    valid= isinstance(job,str) and (PROFILE_ID if kind=="profile" else NATIVE_ID).fullmatch(job)
    if not valid or (kind=="profile" and v.get("profile")!=s["profile"]):
        return outcome("review_required","Keine passende Job-ID bestätigt.",dispatch)
    receipt={"digest":digest,"index":i,"phase":"polling","job":job,"evidence":evidence}
    if row.get("ok") is not True:
        return outcome("review_required","Start nicht erfolgreich bestätigt.",receipt)
    return outcome("waiting",f"Schritt {i+1} gestartet; Ergebnisabfrage über Job-ID.",receipt)
