"""Inactive direct private capture candidate. No application-level encryption.
Only call from reviewed protected public workflow with scoped private storage access.
The existing pinned RNG implementation is reused without altering card selection.
"""
import hashlib
import importlib.util
import json
import re
import time
import urllib.error
from pathlib import Path

ID = re.compile(r"D2-[0-9a-f]{32}")
PIN = "9abfa14814e32d034bd51e65fef9e67a24006935"
TRANSPORT = "protected-direct-private-v4"

def require(ok, message):
    if not ok:
        raise ValueError(message)

def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"))+"\n").encode()

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def blob(raw):
    return hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()

def load_runner(root):
    path = Path(root)/"draw-transport-v2/runner.py"
    require(blob(path.read_bytes()) == PIN, "Pinned RNG changed")
    spec = importlib.util.spec_from_file_location("direct_pinned_rng", path)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    return runner, path.read_text()

def retry_read(fn):
    for i in range(5):
        try:return fn()
        except (OSError,ValueError,KeyError):
            if i==4:raise
            time.sleep(2**i)

def check(ok):
    if not ok:raise ValueError("Readback mismatch")

def terminal(private,entry,parent):
    if entry["state"]=="completed":return True
    if not (entry["state"]=="invalidated_unrecoverable" and entry.get("transport")==TRANSPORT and entry.get("historicalLedgerEligible") is False and entry.get("invalidationAuthorized") is True):return False
    id=entry["id"]
    if not ID.fullmatch(id) or entry.get("invalidationPath")!=f"draw-v2/direct-captures/{id}/invalidation.json":return False
    correction=json.loads(private.read(entry["invalidationPath"],parent))
    failure=private.read(f"draw-v2/direct-captures/{id}/failure-observation.json",parent)
    return (correction["id"]==id and correction["state"]==entry["state"] and correction["historicalLedgerEligible"] is False
            and bool(correction["explicitUserRequest"].strip()) and correction["failureObservationBlob"]==entry["failureObservationBlob"]==blob(failure))

def capture(private, request, issue_number, runner, source, github, progress=lambda phase:None):
    """Private API implements head/read/commit; commit must be leased and read back.
    A durable executing state is written before RNG. Any interruption blocks
    subsequent draws until the original ID is reconciled. No automatic retries.
    """
    require(set(request)=={"id","privateCommit","registrationBlob"}, "Opaque request only")
    id=request["id"]
    require(isinstance(id,str) and ID.fullmatch(id), "Invalid ID")
    require(type(issue_number) is int and issue_number>0, "Invalid issue")
    require(blob(source.encode())==PIN, "Wrong RNG source")
    parent=private.head()
    require(parent==request["privateCommit"], "Private checkpoint advanced")
    registry_path="draw-v2/request-authorizations.json"
    registration_path=f"draw-v2/registrations/{id}/registration.json"
    raw=private.read(registration_path,parent)
    require(blob(raw)==request["registrationBlob"], "Registration changed")
    registration=json.loads(raw)
    registry=json.loads(private.read(registry_path,parent))
    key=sha(("external-draw:"+id).encode())
    entry=registry["requests"].get(key,{})
    require(registration["id"]==id and registration["authorizationKey"]==key
            and registration["transport"]==TRANSPORT and registration["runnerBlob"]==PIN
            and registration["drawType"]=="primary" and registration["historicalLedgerEligible"] is True
            and registration["explicitUserRequest"].strip(), "Invalid registered intent")
    require(all(isinstance(entry.get(k),str) and re.fullmatch(r"[0-9a-f]{40}",entry[k]) and entry[k]==registration.get(k) for k in ("workerBlob","workflowBlob","entryBlob")),"Registry code pins mismatch")
    require(entry.get("id")==id and entry.get("state")=="reserved"
            and entry.get("transport")==TRANSPORT, "No new authorized request")
    require(all(k==key or terminal(private,v,parent) for k,v in registry["requests"].items()),
            "Another outstanding request")
    reservation_path=f"draw-v2/direct-captures/{id}/reservation.json"
    reservation=encode({"id":id,"issueNumber":issue_number,"registrationBlob":blob(raw),
                        "github":github,"state":"executing"})
    entry.update(state="executing",issueNumber=issue_number,reservationBlob=blob(reservation))
    progress("reservation_write")
    reserved=private.commit(parent,{registry_path:encode(registry),reservation_path:reservation})
    progress("reservation_readback")
    retry_read(lambda:check(private.head()==reserved and private.read(reservation_path,reserved)==reservation))
    progress("rng")
    trace=runner.trace({"id":id,"mode":"primary"})
    progress("receipt_serialization")
    receipt=encode({"trace":trace,"executionOutput":runner.compact(trace),"pythonCode":source,
                    "deckSource":source,"metadata":{"id":id,"mode":"primary","synthetic":False,
                    "transport":TRANSPORT,"runnerBlob":PIN,"registrationBlob":blob(raw),
                    "reservationBlob":blob(reservation),"github":github}})
    path=f"draw-v2/direct-captures/{id}/receipt.json"
    progress("private_recovery_write")
    private.save_recovery(id,reserved,path,receipt)
    progress("receipt_commit")
    entry.update(state="failed_preserved" if trace["failed"] else "captured",receiptBlob=blob(receipt))
    committed=private.commit(reserved,{registry_path:encode(registry),path:receipt})
    progress("receipt_readback")
    retry_read(lambda:check(private.head()==committed and private.read(path,committed)==receipt))
    return {"id":id,"privateCommit":committed,"receiptBlob":blob(receipt),
            "receiptSha256":sha(receipt),"state":entry["state"]}
