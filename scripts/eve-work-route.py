"""Persistent Eve work adapter for explicit ZeroPoint plans and named diagnostics.
The existing gateway service grant remains the authority for each tool.
"""
import json
import re
from pathlib import Path

NAME = re.compile(r"[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}\Z")
PREFIX = re.compile(r"^(?:eve[, ]+)?(?:/zeropoint|zeropoint\s+plan)\s+", re.I)
def validate(plan):
    if not isinstance(plan,list) or not 1<=len(plan)<=64:
        raise ValueError("Invalid ZeroPoint plan")
    for step in plan:
        if not isinstance(step,dict) or set(step)!={"name","arguments"} or not isinstance(step["name"],str) or not NAME.fullmatch(step["name"]) or not isinstance(step["arguments"],dict):
            raise ValueError("Invalid ZeroPoint step")
    # Only an explicitly started fixed profile as final step supports persistent reconciliation.
    if any(step["name"].endswith("__start_profile_job") for step in plan[:-1]):
        raise ValueError("Asynchronous profile start must be the final step")
    raw=json.dumps(plan,ensure_ascii=False,separators=(",",":"),allow_nan=False)
    if len(raw.encode("utf-8"))>65536: raise ValueError("Plan too large")
    return raw

def route(text):
    text=text.strip()
    m=PREFIX.match(text)
    if m:
        try: return ("zeropoint_plan",validate(json.loads(text[m.end():])))
        except (ValueError,TypeError,RecursionError): return ("review","")
    natural=re.match(r"^(?:eve[, ]+)?zeropoint\s*:\s*(.+)$",text,re.I)
    if natural:
        request=natural.group(1).strip()
        if len(request)>500:return ("review","")
        return ("zeropoint_natural",request)
    q=" ".join(text.casefold().rstrip(".!?").split())
    q=re.sub(r"^(?:eve[, ]+|bitte |kannst du )","",q)
    match=re.fullmatch(r"(?:prüfe|pruefe|checke|zeige|überprüfe) (?:mir )?(?:bitte )?(?:den )?(?:zeropoint(?:-status| status)?|cachyos(?: über zeropoint)?|cachyos-status)",q)
    if match:
        return ("zeropoint_plan",validate([{"name":"cachyos-admin__admin_info","arguments":{}},{"name":"cachyos-admin__telemetry","arguments":{}}]))
    return None

def result_summary(rows):
    """Render a bounded, factual subset of known diagnostic result schemas."""
    parts=[]
    def num(x):return type(x) in (int,float) and 0<=x<1e18
    def clean(x):
        return "".join(c for c in str(x) if c.isprintable())[:60]
    for row in rows:
        try:
            if row["result"].get("isError"):continue
            val=json.loads(row["result"]["content"][0]["text"])
            suffix=row["name"].split("__",1)[1]
            if not isinstance(val,dict):continue
            if suffix=="telemetry":
                total,free=val.get("memoryTotal"),val.get("memoryFree")
                if num(total) and num(free) and free<=total and total>0:
                    parts.append(f"RAM: {free/2**30:.2f} GiB frei / {total/2**30:.2f} GiB gesamt")
                cpu=val.get("cpuPercent")
                if num(cpu) and cpu<=100:parts.append(f"CPU: {cpu:.1f} %")
                disk=val.get("disk")
                if isinstance(disk,dict):
                    a,t=disk.get("availableBytes"),disk.get("totalBytes")
                    if num(a) and num(t) and a<=t and t>0:parts.append(f"Dateisystem: {a/2**30:.2f} GiB frei / {t/2**30:.2f} GiB")
            elif suffix=="system_process_list":
                processes=val.get("processes")
                if isinstance(processes,list):
                    names=[f"{clean(x.get('name','?'))} (PID {x['pid']})" for x in processes[:8] if isinstance(x,dict) and type(x.get("pid")) is int and x["pid"]>0]
                    if names:parts.append(f"{len(processes)} Prozesse geliefert: "+", ".join(names))
                    if num(val.get("total")):parts.append(f"{val['total']} Prozesse insgesamt")
            elif suffix=="native_capabilities":
                exe=val.get("executables")
                if isinstance(exe,dict):parts.append("Erkannte Programme: "+", ".join(clean(x) for x in list(exe)[:16]))
            elif suffix=="command_profiles":
                profiles=val.get("profiles")
                if isinstance(profiles,list):parts.append("Verfügbare Profile: "+", ".join(clean(x) for x in profiles[:16] if isinstance(x,str)))
        except (ValueError,TypeError,KeyError,IndexError,AttributeError):continue
    return (" | "+" | ".join(parts))[:820] if parts else ""

def run(target, executor=None):
    plan=json.loads(target)
    validate(plan)
    if executor is None:
        from eve_zeropoint import execute
        executor=execute
    result=executor(plan)
    if not isinstance(result,dict): raise ValueError("Invalid result")
    completed=result.get("completed",0)
    if type(completed) is not int or not 0<=completed<=len(plan): raise ValueError("Invalid completion count")
    rows=result.get("results",[])
    if result.get("success") is True and completed==len(plan) and len(rows)==len(plan) and all(isinstance(r,dict) and r.get("ok") is True and not r.get("pending") and r.get("name")==s["name"] for r,s in zip(rows,plan)):
        # Only bounded non-secret execution summary, never raw arguments/output in Telegram.
        return "verified",f"ZeroPoint: {completed}/{len(plan)} Schritte erfolgreich bestätigt."+result_summary(rows),""
    if result.get("pending"):
        if completed==len(plan) and len(rows)==len(plan) and all(isinstance(r,dict) and r.get("ok") is True and r.get("name")==s["name"] and not r.get("pending") for r,s in zip(rows[:-1],plan[:-1])):
            last=rows[-1]; name=plan[-1]["name"]
            if isinstance(last,dict) and last.get("name")==name and last.get("ok") is True and last.get("pending") and name.endswith("__start_profile_job"):
                try:
                    value=json.loads(last["result"]["content"][0]["text"])
                    job=value["id"]; profile=plan[-1]["arguments"]["profile"]
                    if re.fullmatch(r"[a-f0-9]{32}",job) and value.get("profile")==profile and value.get("state") in ("running","cancelling"):
                        return "waiting","ZeroPoint-Profil läuft; Ergebnis wird anhand der Job-ID geprüft.",json.dumps({"device":name.split("__")[0],"id":job,"profile":profile},separators=(",",":"))
                except (ValueError,TypeError,KeyError,IndexError): pass
        return "review_required","ZeroPoint-Auftrag noch nicht abgeschlossen; kein erneuter Start ohne Ergebnisnachweis.",""
    return "review_required",f"ZeroPoint: {completed}/{len(plan)} Schritte beantwortet; vollständiger Erfolg nicht bestätigt. Keine automatische Wiederholung.",""

def run_natural(request,planner=None,executor=None):
    if executor is None:
        from eve_zeropoint import execute_readonly as executor
    try:
        if planner is None:
            try:from eve_zeropoint_natural import plan as planner
            except ModuleNotFoundError as e:
                if e.name!="jsonschema":raise
                # Keep the existing system-Python worker and isolate this dependency.
                import subprocess
                base=Path(__file__).resolve().parent
                python=base/".mcp-venv/bin/python"
                script=base/"eve_zeropoint_natural.py"
                def planner(text):
                    r=subprocess.run([str(python),str(script)],input=json.dumps(text),capture_output=True,text=True,timeout=150,check=True)
                    if len(r.stdout)>65536:raise ValueError("Planner response too large")
                    return json.loads(r.stdout)
        target=validate(planner(request))
    except Exception:
        return "review_required","ZeroPoint: kein gültiger Diagnoseplan erzeugt; nichts ausgeführt.",""
    return run(target,executor)

def reconcile(linked,executor=None):
    ref=json.loads(linked)
    if not isinstance(ref,dict) or set(ref)!={"device","id","profile"} or not re.fullmatch(r"[a-z][a-z0-9-]{0,23}",ref["device"]) or not re.fullmatch(r"[a-f0-9]{32}",ref["id"]) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,31}",ref["profile"]):
        raise ValueError("Invalid stored profile receipt")
    if executor is None:
        from eve_zeropoint import execute
        executor=execute
    name=ref["device"]+"__read_profile_job"
    r=executor([{"name":name,"arguments":{"id":ref["id"],"offset":0}}])
    try:
        row=r["results"][0]
        if row["name"]!=name or row["result"].get("isError"): raise ValueError("Unverified result")
        value=json.loads(row["result"]["content"][0]["text"])
        if value["id"]!=ref["id"] or value["profile"]!=ref["profile"]: raise ValueError("Identity mismatch")
    except (ValueError,KeyError,TypeError,IndexError): raise TimeoutError("ZeroPoint result unavailable")
    if value["state"] in ("running","cancelling"): return "waiting","ZeroPoint-Profil läuft weiterhin.",linked
    if value["state"]=="succeeded" and value.get("exitCode")==0: return "verified","ZeroPoint-Profil erfolgreich beendet (Exit-Code 0).",linked
    return "review_required","ZeroPoint-Profil nicht erfolgreich abgeschlossen. Keine automatische Wiederholung.",linked
