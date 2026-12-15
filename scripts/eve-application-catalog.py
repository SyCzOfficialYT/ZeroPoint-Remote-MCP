"""Owner-local, revision-pinned application recipes. No model-generated executable paths."""
import json,re,stat,os
from pathlib import Path
DEFAULT=Path.home()/".config/zeropoint/eve-applications.json"
def normalize(text):
    text=" ".join(text.casefold().strip().split()).rstrip(".!?")
    return re.sub(r"^(?:eve[, ]+)?(?:zeropoint\s*:\s*)?(?:bitte\s+)?","",text).strip()
def load(path=DEFAULT):
    p=Path(path);s=p.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_size>65536 or (os.name!="nt" and s.st_mode&0o077):
        raise ValueError("Private local application registry required")
    data=json.loads(p.read_text(encoding="utf-8"))
    if not isinstance(data,dict) or set(data)!={"version","recipes"} or data["version"]!=1 or not isinstance(data["recipes"],list) or not 1<=len(data["recipes"])<=32:
        raise ValueError("Invalid registry")
    recipes={};aliases={}
    from eve_zeropoint_workflow import validate
    for r in data["recipes"]:
        if not isinstance(r,dict) or set(r)!={"id","aliases","steps"} or not isinstance(r["id"],str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,47}",r["id"]) or r["id"] in recipes or not isinstance(r["aliases"],list) or not 1<=len(r["aliases"])<=16:
            raise ValueError("Invalid recipe")
        steps=r["steps"];target=validate(steps)
        # Every registered application must have a pinned script, plus a later output check.
        for i,step in enumerate(steps):
            if step["kind"]=="application":
                if "script_sha256" not in step or "script_bytes" not in step:
                    raise ValueError("Unpinned application script")
                if not any(x["kind"]=="artifact" and x["device"]==step["device"] and x["filename"]!=step["script"] for x in steps[i+1:]):
                    raise ValueError("Missing output check")
        recipes[r["id"]]=target
        for a in r["aliases"]:
            if not isinstance(a,str) or not 4<=len(a)<=180:raise ValueError("Invalid alias")
            q=normalize(a)
            if not q or q in aliases:raise ValueError("Ambiguous alias")
            aliases[q]=r["id"]
    return recipes,aliases
def route(text,path=DEFAULT):
    explicit=re.fullmatch(r"(?:eve[, ]+)?/zeropoint-app\s+([a-z][a-z0-9-]{0,47})",text.strip(),re.I)
    try:recipes,aliases=load(path)
    except FileNotFoundError:return ("review","") if explicit else None
    except (ValueError,OSError,TypeError,KeyError):return ("review","") if explicit else None
    rid=explicit.group(1).lower() if explicit else aliases.get(normalize(text))
    if rid in recipes:return "zeropoint_workflow",recipes[rid]
    return ("review","") if explicit else None
