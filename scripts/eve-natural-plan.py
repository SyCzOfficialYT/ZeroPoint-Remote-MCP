"""Plan explicit ZeroPoint diagnostics from the current authorized read-only catalog.
Model output is a proposal, not authority. Never pass tokens or tool results to the model.
"""
import json,re,time,urllib.request
from jsonschema import Draft202012Validator

NAME=re.compile(r"[a-z][a-z0-9-]{0,23}__[A-Za-z0-9_-]{1,38}\Z")

def catalog_index(catalog):
    if not isinstance(catalog,list) or not 1<=len(catalog)<=100:
        raise ValueError("No current read-only tools")
    out={}
    for t in catalog:
        if not isinstance(t,dict) or not NAME.fullmatch(t.get("name","")) or t["name"] in out:
            raise ValueError("Invalid catalog")
        schema=t.get("inputSchema")
        if not isinstance(schema,dict) or schema.get("type")!="object":
            raise ValueError("Invalid tool schema")
        Draft202012Validator.check_schema(schema)
        # Remote schema references are not supported.
        if '"$ref"' in json.dumps(schema) or '"$dynamicRef"' in json.dumps(schema):
            raise ValueError("External schema references not supported")
        out[t["name"]]=t
    return out

def validate_proposal(raw,catalog):
    if not isinstance(raw,str) or len(raw)>16000:
        raise ValueError("Invalid model response")
    index=catalog_index(catalog)
    data=json.loads(raw)
    if not isinstance(data,dict) or set(data)!={"steps"} or not isinstance(data["steps"],list) or not 1<=len(data["steps"])<=8:
        raise ValueError("No valid plan")
    plan=[]
    for step in data["steps"]:
        if not isinstance(step,dict) or set(step)!={"name","arguments"} or step.get("name") not in index or not isinstance(step.get("arguments"),dict):
            raise ValueError("Unknown or invalid step")
        schema=index[step["name"]]["inputSchema"]
        Draft202012Validator(schema).validate(step["arguments"])
        if set(step["arguments"])-set(schema.get("properties",{})):
            raise ValueError("Unknown argument")
        plan.append(step)
    return plan

def local_model(prompt):
    endpoint="http://127.0.0.1:18777/v1/chat/completions"
    body={"model":"qwen3:8b","stream":True,"max_tokens":256,"messages":[{"role":"system","content":"Return only a JSON object with steps. Never invent tools or arguments. /no_think"},{"role":"user","content":prompt}]}
    req=urllib.request.Request(endpoint,data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Accept":"text/event-stream"})
    start=time.monotonic();parts=[];done=False
    with urllib.request.urlopen(req,timeout=85) as r:
        for line in r:
            if time.monotonic()-start>120:raise TimeoutError("Local planner deadline")
            if not line.startswith(b"data:"):continue
            val=line[5:].strip()
            if val==b"[DONE]":done=True;break
            choices=json.loads(val).get("choices",[])
            if choices:parts.append(choices[0].get("delta",{}).get("content") or "")
            if sum(map(len,parts))>16000:raise ValueError("Planner response too large")
    if not done:raise ValueError("Incomplete model response")
    return "".join(parts)

def plan(request,catalog=None,model=None):
    if not isinstance(request,str) or not 1<=len(request)<=500:
        raise ValueError("Invalid request")
    if catalog is None:
        from eve_zeropoint import discover
        catalog=discover()
    index=catalog_index(catalog)
    # Deterministic direct route for explicit, unambiguous process counts.
    q=" ".join(request.casefold().strip(" .!?").split())
    m=re.fullmatch(r"(?:zeige|liste) (?:mir )?(?:die )?([1-9][0-9]?|ein|eine|einen|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn) (?:laufende |aktive )?prozesse(?: auf cachyos)?",q)
    counts={"ein":1,"eine":1,"einen":1,"zwei":2,"drei":3,"vier":4,"fünf":5,"sechs":6,"sieben":7,"acht":8,"neun":9,"zehn":10}
    if m:
        names=[n for n in index if n.endswith("__system_process_list") and ("auf cachyos" not in q or n.startswith("cachyos-"))]
        if len(names)==1:
            raw=m.group(1)
            count=int(raw) if raw.isdigit() else counts[raw]
            return validate_proposal(json.dumps({"steps":[{"name":names[0],"arguments":{"limit":count}}]}),catalog)
    # Explicit common diagnostics do not require a generative model.
    # Only use a unique tool currently granted to this client.
    routes=[
      (r"(?:wie viel|wieviel) (?:ram|arbeitsspeicher|speicherplatz) (?:steht (?:momentan |aktuell )?zur verfügung|ist (?:momentan |aktuell )?frei)(?: auf cachyos)?","telemetry"),
      (r"(?:wie hoch ist (?:die )?|zeige (?:mir )?(?:die )?)(?:aktuelle )?(?:cpu[- ]auslastung|ram[- ]auslastung|speicherauslastung|systemauslastung)(?: auf cachyos)?","telemetry"),
      (r"(?:zeige|prüfe|checke) (?:mir )?(?:den )?(?:freien speicherplatz|systemstatus|ressourcenstatus)(?: auf cachyos)?","telemetry"),
      (r"(?:welche (?:programme|anwendungen|skriptwerkzeuge) (?:sind verfügbar|sind installiert|werden erkannt)|zeige (?:mir )?(?:die )?verfügbaren (?:programme|anwendungen))(?: auf cachyos)?","native_capabilities"),
      (r"(?:welche (?:befehlsprofile|profile) sind verfügbar|zeige (?:mir )?(?:die )?verfügbaren (?:befehlsprofile|profile))(?: auf cachyos)?","command_profiles"),
    ]
    for pattern,suffix in routes:
        if re.fullmatch(pattern,q):
            names=[n for n in index if n.endswith("__"+suffix) and ("auf cachyos" not in q or n.startswith("cachyos-"))]
            if len(names)==1:
                return validate_proposal(json.dumps({"steps":[{"name":names[0],"arguments":{}}]}),catalog)
    # Smaller descriptions and compact IDs reduce context on the CPU model.
    aliases={str(i):t for i,t in enumerate(index.values(),1)}
    tools=[]
    for alias,t in aliases.items():
        sc=t["inputSchema"]
        props=sc.get("properties",{})
        tools.append({"id":alias,"tool":t["name"],"description":t.get("description","")[:70],"args":{k:{f:v[f] for f in ("type","enum","minimum","maximum") if f in v} for k,v in props.items() if isinstance(v,dict)},"required":sc.get("required",[])})
    prompt="Choose necessary read-only tools for the request. Return only JSON {\"steps\":[{\"id\":\"1\",\"arguments\":{}}]}. If impossible return {\"steps\":[]}. Do not invent parameters.\n"+json.dumps({"tools":tools,"request":request},ensure_ascii=False,separators=(",",":"))
    if len(prompt)>6500:raise ValueError("Catalog exceeds local model context")
    raw=(model or local_model)(prompt)
    if not isinstance(raw,str) or len(raw)>16000:raise ValueError("Invalid model response")
    data=json.loads(raw)
    if not isinstance(data,dict) or set(data)!={"steps"} or not isinstance(data["steps"],list) or not 1<=len(data["steps"])<=8:raise ValueError("No valid plan")
    steps=[]
    for step in data["steps"]:
        if not isinstance(step,dict) or set(step)!={"id","arguments"} or str(step["id"]) not in aliases:raise ValueError("Unknown tool ID")
        steps.append({"name":aliases[str(step["id"])]["name"],"arguments":step["arguments"]})
    return validate_proposal(json.dumps({"steps":steps}),catalog)

if __name__=="__main__":
    import sys
    raw=sys.stdin.buffer.read(8193)
    if len(raw)>8192:raise ValueError("Request too large")
    print(json.dumps(plan(json.loads(raw)),ensure_ascii=False))
