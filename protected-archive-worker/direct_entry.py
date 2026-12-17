"""Protected public entry point for direct private capture. No public plaintext."""
import json
import os
import re
import urllib.error
from pathlib import Path
from worker import Api, PUBLIC, PRIVATE, require, HEX
from direct_capture import capture, load_runner, ID

WORKFLOW=PUBLIC+"/.github/workflows/protected-direct-capture.yml@refs/heads/main"

def parse(event):
    i=event.get("issue",{})
    require(event.get("action")=="opened" and event.get("repository",{}).get("full_name")==PUBLIC
            and event.get("sender",{}).get("login")=="tcannon06"
            and i.get("user",{}).get("login")=="tcannon06" and i.get("author_association")=="OWNER","Wrong event")
    def unique(pairs):
        d={}
        for k,v in pairs:
            require(k not in d,"Duplicate key");d[k]=v
        return d
    raw=i.get("body")
    require(isinstance(raw,str) and len(raw)<512,"Invalid opaque body")
    q=json.loads(raw,object_pairs_hook=unique)
    require(set(q)=={"id","privateCommit","registrationBlob"} and ID.fullmatch(q["id"])
            and HEX.fullmatch(q["privateCommit"]) and HEX.fullmatch(q["registrationBlob"])
            and i["title"]=="Tarot direct request "+q["id"],"Wrong request")
    return q,i["number"]

def main():
    phase="preflight"
    def progress(value):
        nonlocal phase
        phase=value
        print("Capture phase: "+phase,flush=True)
    try:
        require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==PUBLIC
                and os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_WORKFLOW_REF")==WORKFLOW
                and os.environ.get("GITHUB_EVENT_NAME")=="issues" and os.environ.get("PROTECTED_ARCHIVE_WORKER_ENABLED")=="true","Inactive")
        public=Api(PUBLIC,os.environ.get("GITHUB_TOKEN",""))
        b=public.call("branches/main")
        require(b["protected"] is True and b["commit"]["sha"]==os.environ["GITHUB_SHA"],"Unprotected or stale code")
        private=Api(PRIVATE,os.environ.get("TAROT_ARCHIVE_TOKEN",""))
        require(private.call("")["private"] is True,"Private target required")
        q,number=parse(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()))
        reg=json.loads(private.read(f"draw-v2/registrations/{q['id']}/registration.json",q["privateCommit"]))
        from direct_capture import blob
        root=Path(__file__).resolve().parent.parent
        for path,key in [(".github/workflows/protected-direct-capture.yml","workflowBlob"),("protected-archive-worker/direct_capture.py","workerBlob"),("protected-archive-worker/direct_entry.py","entryBlob")]:
            require(blob((root/path).read_bytes())==reg[key],"Registration code pin mismatch")
        runner,source=load_runner(Path(__file__).resolve().parent.parent)
        github={k:os.environ[k] for k in ("GITHUB_REPOSITORY","GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_SHA","GITHUB_WORKFLOW_REF")}
        result=capture(private,q,number,runner,source,github,progress)
        print(json.dumps({"directReceiptEvidenceV4":result},separators=(",",":")))
        require(result["state"]=="captured","Failed capture preserved")
    except Exception as e:
        code=e.code if isinstance(e,urllib.error.HTTPError) else None
        print(json.dumps({"captureFailure":{"phase":phase,"exceptionType":type(e).__name__,"httpStatus":code}}),flush=True)
        print("Direct capture stopped; reconcile original ID. No automatic redraw.")
        raise SystemExit(1)
if __name__=="__main__":main()
