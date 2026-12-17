"""Protected same-ID recovery of a proven pre-RNG failure. No write or RNG retry."""
import json
import os
import re
import urllib.error
import urllib.request
import urllib.parse
from pathlib import Path
from worker import Api, PUBLIC, PRIVATE, require, HEX
from direct_capture import ID, PIN, TRANSPORT, blob, sha, encode, load_runner, terminal, retry_read, check

WORKFLOW=".github/workflows/protected-pre-rng-recovery.yml"
ORIGINAL_WORKFLOW=".github/workflows/protected-direct-capture.yml"
ORIGINAL_CAPTURE_BLOB="1f5a4632d6b363bccbd0cef4a38764a799f6f08f"
ROOT=Path(__file__).resolve().parent.parent

def parse(event):
    i=event.get("issue",{})
    require(event.get("action")=="opened" and event.get("repository",{}).get("full_name")==PUBLIC
            and event.get("sender",{}).get("login")=="tcannon06" and i.get("user",{}).get("login")=="tcannon06"
            and i.get("author_association")=="OWNER","Wrong recovery event")
    def unique(pairs):
        d={}
        for k,v in pairs:
            require(k not in d,"Duplicate key");d[k]=v
        return d
    raw=i.get("body")
    require(isinstance(raw,str) and len(raw)<512,"Opaque request only")
    q=json.loads(raw,object_pairs_hook=unique)
    require(set(q)=={"id","privateCommit","authorizationBlob"} and ID.fullmatch(q["id"])
            and HEX.fullmatch(q["privateCommit"]) and HEX.fullmatch(q["authorizationBlob"])
            and i["title"]=="Tarot recovery request "+q["id"],"Invalid recovery request")
    return q,i["number"]

def fetch_logs(token,job):
    class Redirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,req,fp,code,msg,headers,newurl):
            require(newurl.startswith("https://"),"Unsafe log redirect")
            q=super().redirect_request(req,fp,code,msg,headers,newurl)
            if q is not None and urllib.parse.urlsplit(newurl).hostname!=urllib.parse.urlsplit(req.full_url).hostname:
                q.remove_header("Authorization")
            return q
    url="https://api.github.com/repos/"+PUBLIC+"/actions/jobs/"+str(int(job))+"/logs"
    req=urllib.request.Request(url,headers={"Authorization":"Bearer "+token,"Accept":"application/vnd.github+json","User-Agent":"tarot-recovery"})
    with urllib.request.build_opener(Redirect()).open(req,timeout=30) as r:
        return r.read(2000000).decode("utf-8","strict")

def verify_failure(public,reg,old,failure,get_logs):
    id=reg["id"];g=old["github"]
    require(old["id"]==failure["id"]==id and old["state"]=="executing"
            and reg["workerBlob"]==ORIGINAL_CAPTURE_BLOB and failure["workerBlob"]==ORIGINAL_CAPTURE_BLOB
            and failure["state"]=="failed_before_rng_observed" and failure["rngPhaseObserved"] is False
            and failure["publicIssue"]==old["issueNumber"] and failure["registrationBlob"]==old["registrationBlob"]
            and str(failure["publicRun"])==str(g["GITHUB_RUN_ID"]),"Original failure binding mismatch")
    run=public.call("actions/runs/"+str(failure["publicRun"]))
    require(run["status"]=="completed" and run["conclusion"]=="failure" and run["event"]=="issues"
            and run["head_branch"]=="main" and run["actor"]["login"]=="tcannon06"
            and run["head_sha"]==g["GITHUB_SHA"]==failure["publicCommit"]
            and str(run["run_attempt"])==str(g["GITHUB_RUN_ATTEMPT"])=="1"
            and run["path"].split("@")[0]==ORIGINAL_WORKFLOW,"Prior run not a first-attempt terminal failure")
    for path,key in [(ORIGINAL_WORKFLOW,"workflowBlob"),("protected-archive-worker/direct_capture.py","workerBlob"),("protected-archive-worker/direct_entry.py","entryBlob")]:
        require(blob(public.read(path,run["head_sha"]))==reg[key],"Historical code pin mismatch")
    issue=public.call("issues/"+str(old["issueNumber"]));q=json.loads(issue["body"])
    require(issue["title"]=="Tarot direct request "+id and issue["user"]["login"]=="tcannon06"
            and issue["author_association"]=="OWNER" and q["id"]==id and q["registrationBlob"]==old["registrationBlob"]
            and q["privateCommit"]==failure["registrationCommit"],"Original issue mismatch")
    jobs=public.call("actions/runs/"+str(run["id"])+"/attempts/1/jobs")["jobs"]
    matches=[j for j in jobs if j["name"]=="capture" and j["id"]==failure["publicJob"] and j["conclusion"]=="failure"]
    require(len(matches)==1,"Original failed job missing")
    log=get_logs(matches[0]["id"])
    phases=re.findall(r"Capture phase: ([a-z_]+)",log)
    observations=[]
    for line in log.splitlines():
        i=line.find('{"captureFailure":')
        if i>=0:
            try:observations.append(json.loads(line[i:])["captureFailure"])
            except (ValueError,KeyError):pass
    require(phases==["reservation_write"] and len(observations)==1
            and observations[0]["phase"]=="reservation_write" and "directReceiptEvidenceV4" not in log,
            "Cannot prove failure before RNG")
    return True

def absent(call):
    try:call()
    except urllib.error.HTTPError as e:
        if e.code==404:return True
        raise
    return False

def recover(private,public,q,issue_number,runner,source,github,pins,get_logs,progress=lambda x:None):
    require(blob(source.encode())==PIN,"RNG source changed")
    id=q["id"];parent=private.head()
    require(parent==q["privateCommit"],"Recovery checkpoint advanced")
    registry_path="draw-v2/request-authorizations.json"
    prefix=f"draw-v2/direct-captures/{id}/"
    registry=json.loads(private.read(registry_path,parent))
    key=sha(("external-draw:"+id).encode());entry=registry["requests"].get(key,{})
    require(entry.get("id")==id and entry.get("state")=="recovery_reserved" and entry.get("transport")==TRANSPORT
            and entry.get("recoveryAuthorizationBlob")==q["authorizationBlob"] and entry.get("recoveryPins")==pins,
            "No one-time recovery authorization")
    require(all(k==key or terminal(private,v,parent) for k,v in registry["requests"].items()),"Another outstanding request")
    raw=private.read(f"draw-v2/registrations/{id}/registration.json",parent);reg=json.loads(raw)
    auth_raw=private.read(prefix+"recovery-authorization.json",parent);auth=json.loads(auth_raw)
    old_raw=private.read(prefix+"reservation.json",parent);old=json.loads(old_raw)
    fail_raw=private.read(prefix+"failure-observation.json",parent);failure=json.loads(fail_raw)
    require(reg["id"]==id and reg["authorizationKey"]==key and reg["transport"]==TRANSPORT
            and reg["runnerBlob"]==PIN and reg["drawType"]=="primary" and reg["historicalLedgerEligible"] is True
            and bool(reg["explicitUserRequest"].strip()),"Original registration invalid")
    require(auth["id"]==id and auth["explicitUserRequest"].strip() and auth["policy"]=="one execution only after proven pre-RNG failure"
            and auth["registrationBlob"]==blob(raw)==old["registrationBlob"]==entry["originalRegistrationBlob"]
            and auth["originalReservationBlob"]==blob(old_raw)==entry["originalReservationBlob"]==entry["reservationBlob"]
            and auth["failureObservationBlob"]==blob(fail_raw) and failure["reservationBlob"]==blob(old_raw)
            and blob(auth_raw)==q["authorizationBlob"] and auth["pins"]==pins
            and entry["issueNumber"]==old["issueNumber"],"Recovery inputs changed")
    require(absent(lambda:private.read(prefix+"receipt.json",parent))
            and absent(lambda:private.read(prefix+"reservation-recovery.json",parent))
            and absent(lambda:private.call("git/ref/heads/recovery/direct-"+id)),
            "Receipt or recovery attempt already exists")
    progress("original_failure_verification")
    verify_failure(public,reg,old,failure,get_logs)
    reservation=encode({"id":id,"issueNumber":issue_number,"registrationBlob":blob(raw),"github":github,
                        "state":"executing","recoveryAuthorizationBlob":blob(auth_raw),"originalReservationBlob":blob(old_raw)})
    entry.update(state="executing",recoveryIssueNumber=issue_number,reservationBlob=blob(reservation))
    path=prefix+"reservation-recovery.json"
    progress("reservation_write")
    reserved=private.commit(parent,{registry_path:encode(registry),path:reservation})
    progress("reservation_readback")
    retry_read(lambda:check(private.head()==reserved and private.read(path,reserved)==reservation))
    progress("rng")
    trace=runner.trace({"id":id,"mode":"primary"})
    progress("receipt_serialization")
    receipt=encode({"trace":trace,"executionOutput":runner.compact(trace),"pythonCode":source,"deckSource":source,
                    "metadata":{"id":id,"mode":"primary","synthetic":False,"transport":TRANSPORT,
                    "runnerBlob":PIN,"registrationBlob":blob(raw),"reservationBlob":blob(reservation),"github":github,
                    "recoveryAuthorizationBlob":blob(auth_raw),"originalReservationBlob":blob(old_raw)}})
    progress("private_recovery_write")
    path=prefix+"receipt.json";private.save_recovery(id,reserved,path,receipt)
    progress("receipt_commit")
    entry.update(state="failed_preserved" if trace["failed"] else "captured",receiptBlob=blob(receipt))
    committed=private.commit(reserved,{registry_path:encode(registry),path:receipt})
    progress("receipt_readback")
    retry_read(lambda:check(private.head()==committed and private.read(path,committed)==receipt))
    return {"id":id,"privateCommit":committed,"receiptBlob":blob(receipt),"receiptSha256":sha(receipt),"state":entry["state"]}

def main():
    phase="preflight"
    def progress(v):
        nonlocal phase
        phase=v;print("Recovery phase: "+v,flush=True)
    try:
        require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==PUBLIC
                and os.environ.get("GITHUB_REF")=="refs/heads/main"
                and os.environ.get("GITHUB_WORKFLOW_REF")==PUBLIC+"/"+WORKFLOW+"@refs/heads/main"
                and os.environ.get("GITHUB_EVENT_NAME")=="issues"
                and os.environ.get("PROTECTED_ARCHIVE_WORKER_ENABLED")=="true","Inactive recovery")
        public=Api(PUBLIC,os.environ.get("GITHUB_TOKEN",""));private=Api(PRIVATE,os.environ.get("TAROT_ARCHIVE_TOKEN",""))
        b=public.call("branches/main")
        require(b["protected"] is True and b["commit"]["sha"]==os.environ["GITHUB_SHA"] and private.call("")["private"] is True,"Wrong protected context")
        q,number=parse(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()))
        pins={k:blob((ROOT/path).read_bytes()) for path,k in [(WORKFLOW,"workflowBlob"),("protected-archive-worker/pre_rng_recovery.py","recoveryBlob"),("protected-archive-worker/worker.py","workerBlob")]}
        runner,source=load_runner(ROOT)
        github={k:os.environ[k] for k in ("GITHUB_REPOSITORY","GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_SHA","GITHUB_WORKFLOW_REF")}
        result=recover(private,public,q,number,runner,source,github,pins,lambda job:fetch_logs(os.environ["GITHUB_TOKEN"],job),progress)
        print(json.dumps({"directReceiptEvidenceV4":result},separators=(",",":")))
        require(result["state"]=="captured","Failed capture preserved")
    except Exception as e:
        print(json.dumps({"recoveryFailure":{"phase":phase,"exceptionType":type(e).__name__,"httpStatus":e.code if isinstance(e,urllib.error.HTTPError) else None}}),flush=True)
        print("Recovery stopped; reconcile original ID. No automatic retry.")
        raise SystemExit(1)
if __name__=="__main__":main()
