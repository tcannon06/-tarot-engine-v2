"""Stage one request authorization; commit with expected-head lease BEFORE public submission.
Automatic internal binding; no user nonce. One outstanding execution through presentation.
A new ID requires a new explicit draw request; retries recover the existing ID.
"""
import hashlib,json,sys,re
from external_gate import api
from pathlib import Path
def reconcile(registry,fetch=api):
    legacy=set(registry.get('legacyExternalIds',[]));known=legacy|{v['id'] for v in registry['requests'].values()}
    remote={kind:{x['name'][:-5] for x in fetch('contents/draw-transport-v2/'+kind+'?ref=main') if x['name'].endswith('.json')} for kind in ('requests','reservations','captures')}
    if not remote['captures']<=remote['reservations']<=remote['requests']<=known:raise ValueError('Unaccounted external request or receipt; reconcile before drawing')
    if remote['requests']-remote['captures']:raise ValueError('Unresolved external request; recover original')
    for v in registry["requests"].values():
        if v["state"] in ("archived","completed") and v["id"] not in remote["captures"]:raise ValueError("Missing original capture")
    return remote

def reserve(registry,id):
    if not re.fullmatch(r"D2-[0-9a-f]{32}",id):raise ValueError("External ID required")
    k=hashlib.sha256(("external-draw:"+id).encode()).hexdigest()
    entries=registry["requests"]
    if k in entries:
        if entries[k]["id"]!=id:raise ValueError("Authorization already bound; recover original ID")
        return k
    if any(v["state"] in ("reserved","captured","archived") for v in entries.values()):raise ValueError("Unresolved request; recover first")
    if any(v["id"]==id for v in entries.values()):raise ValueError("ID already registered")
    entries[k]={"id":id,"state":"reserved"}
    return k
if __name__=="__main__":
    source,id,out=sys.argv[1:]
    registry=json.loads(Path(source).read_bytes());reconcile(registry);k=reserve(registry,id)
    with Path(out).open("x") as f:json.dump(registry,f,indent=2)
    print(k)
