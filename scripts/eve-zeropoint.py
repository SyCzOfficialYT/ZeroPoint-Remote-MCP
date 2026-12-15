"""Local Eve client bridge. No owner credential or implicit command execution."""
import json
import os
import stat
import subprocess
from pathlib import Path

def _call(plan, config=None, discovery=False, readonly=False, workflow=False):
    if not discovery and (not isinstance(plan, list) or not 1 <= len(plan) <= 64):
        raise ValueError("Invalid ZeroPoint plan")
    cfg = Path(config or Path.home()/".config/zeropoint/eve-client.json")
    s = cfg.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_size > 32768 or (os.name != "nt" and s.st_mode & 0o077):
        raise ValueError("Private ZeroPoint client configuration required")
    c = json.loads(cfg.read_text(encoding="utf-8"))
    script, env_file = Path(c["adapter"]), Path(c["environment"])
    for p in (script, env_file):
        if not p.is_absolute() or p.is_symlink() or not p.is_file():
            raise ValueError("Invalid local client path")
    s = env_file.lstat()
    if s.st_nlink != 1 or (os.name != "nt" and s.st_mode & 0o077):
        raise ValueError("Private client environment required")
    data = json.dumps(plan, ensure_ascii=False)
    if len(data.encode("utf-8")) > 65536:
        raise ValueError("Plan too large")
    env = {k:v for k,v in os.environ.items() if not k.startswith("ZP_") and k not in ("NODE_OPTIONS","NODE_PATH")}
    try:
        r = subprocess.run([c["node"], "--env-file="+str(env_file), str(script), ("--workflow-catalog" if workflow else "--catalog") if discovery else "--readonly" if readonly else "-"],
                           input=data, text=True, capture_output=True, timeout=100, env=env)
    except subprocess.TimeoutExpired:
        return {"success":False,"state":"unknown","error":"Client deadline; inspect remote state before retrying."}
    try:
        result = json.loads(r.stdout)
        if discovery:
            if not isinstance(result,list) or len(result)>100: raise ValueError("Invalid catalog")
            return result
        if not isinstance(result,dict) or not isinstance(result.get("success"),bool):
            raise ValueError("Invalid result")
        return result
    except (ValueError,TypeError):
        if discovery: raise RuntimeError("ZeroPoint discovery failed")
        return {"success":False,"error":"ZeroPoint client failed; inspect local configuration and connectivity."}

def execute(plan,config=None):
    return _call(plan,config)

def execute_readonly(plan,config=None):
    return _call(plan,config,readonly=True)

def discover_workflow(config=None):
    result=_call(None,config,discovery=True,workflow=True)
    if not isinstance(result,list):raise RuntimeError("ZeroPoint workflow discovery unavailable")
    return result

def discover(config=None):
    result=_call(None,config,discovery=True)
    if not isinstance(result,list):raise RuntimeError("ZeroPoint discovery unavailable")
    return result

if __name__ == "__main__":
    import sys
    raw=sys.stdin.buffer.read(65537)
    if len(raw)>65536: raise ValueError("Plan too large")
    print(json.dumps(execute(json.loads(raw)),ensure_ascii=False))
