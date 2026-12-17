"""Ephemeral protected-job evidence cache: verify twice, retrieve once.
No network, RNG, scoring, public writes or persistent cache in this module.
"""
import hashlib
import json
import os
from pathlib import Path

def require(ok,msg):
    if not ok:raise ValueError(msg)

def canonical(x):
    return json.dumps(x,sort_keys=True,separators=(",",":"),ensure_ascii=False)

def identity(reg,raw,registry,run_context):
    return hashlib.sha256(canonical({"registration":reg,"receiptSha256":hashlib.sha256(raw).hexdigest(),
        "registry":registry,"workerRun":run_context}).encode()).hexdigest()

def verify_cached(*,mode,path,binding,verify,fetch,fetch_logs):
    """Replay only the successful first pass's responses; rerun every assertion."""
    require(mode in ("record","replay"),"Invalid evidence cache mode")
    path=Path(path)
    require(path.is_absolute() and path.parent.is_dir() and not path.is_symlink(),"Unsafe cache path")
    if mode=="record":
        require(not path.exists(),"Evidence cache already exists")
        responses={}
    else:
        require(path.is_file() and path.stat().st_mode & 0o077 == 0,"Missing or insecure evidence cache")
        record=json.loads(path.read_bytes())
        require(set(record)=={"binding","responses","proof"} and record["binding"]==binding,"Evidence cache binding changed")
        responses=record["responses"]
        require(isinstance(responses,dict) and responses,"Empty evidence cache")
    used=set()
    def get(kind,key,fn):
        k=canonical([kind,key]);used.add(k)
        if k not in responses:
            require(mode=="record","Evidence replay requested unknown response")
            responses[k]=fn(key)
        return json.loads(canonical(responses[k]))
    proof=verify(lambda key:get("api",key,fetch),lambda key:get("log",key,fetch_logs))
    require(isinstance(proof,dict) and proof.get("status")=="external_verified","Unsuccessful proof")
    if mode=="record":
        require(responses,"No external evidence recorded")
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,"w",encoding="utf-8") as out:
            out.write(canonical({"binding":binding,"responses":responses,"proof":proof}))
            out.flush();os.fsync(out.fileno())
    else:
        require(used==set(responses) and proof==record["proof"],"Evidence replay differs")
    return proof
