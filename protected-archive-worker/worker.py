"""Protected private deterministic completion. No card RNG; never print plaintext.
The staging issue contains only an opaque ID and a pinned private commit/manifest.
"""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from datetime import datetime
from zoneinfo import ZoneInfo
import urllib.parse
import urllib.request
import urllib.error
import time

PUBLIC="tcannon06/-tarot-engine-v2"
PRIVATE="tcannon06/tarot-log"
ID=re.compile(r"D2-[0-9a-f]{32}")
HEX=re.compile(r"[0-9a-f]{40}")
SELF=Path(__file__).resolve().parent

def require(ok,msg):
    if not ok:raise ValueError(msg)

def blob(raw):return hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
def enc(v):return json.dumps(v,separators=(",",":")).encode()

def event_request(event):
    i=event.get("issue",{})
    require(event.get("action")=="opened" and event.get("repository",{}).get("full_name")==PUBLIC
            and event.get("sender",{}).get("login")=="tcannon06" and i.get("user",{}).get("login")=="tcannon06"
            and i.get("author_association")=="OWNER","Wrong processing event")
    def unique(pairs):
        d={}
        for k,v in pairs:
            require(k not in d,"Duplicate key");d[k]=v
        return d
    raw=i.get("body")
    require(isinstance(raw,str) and len(raw)<512,"Invalid opaque body")
    q=json.loads(raw,object_pairs_hook=unique)
    require(isinstance(q,dict) and set(q)=={"id","privateCommit","manifestBlob"} and ID.fullmatch(q["id"])
            and HEX.fullmatch(q["privateCommit"]) and HEX.fullmatch(q["manifestBlob"])
            and i.get("title")=="Tarot processing request "+q["id"],"Invalid processing request")
    return q

class CommitHeadReadbackError(ValueError): pass
class CommitFileReadbackError(ValueError): pass
class CommitConcurrentHeadError(ValueError): pass

class Api:
    def __init__(self,repo,token):
        require(repo in (PUBLIC,PRIVATE) and bool(token),"Missing scoped credential")
        self.repo=repo;self.token=token
    def call(self,path,method="GET",body=None):
        require(not path.startswith("/") and ".." not in path,"Invalid API path")
        url="https://api.github.com/repos/"+self.repo+("/"+path if path else "")
        h={"Authorization":"Bearer "+self.token,"Accept":"application/vnd.github+json","User-Agent":"tarot-protected-worker"}
        if body is not None:h["Content-Type"]="application/json"
        req=urllib.request.Request(url,data=enc(body) if body is not None else None,headers=h,method=method)
        # Reject redirects here; credentials must never be forwarded to arbitrary URLs.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args,**kwargs):raise ValueError("Unexpected API redirect")
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=45) as r:
            return json.load(r)
    def head(self):return self.call("git/ref/heads/main")["object"]["sha"]
    def read(self,path,ref):
        require(HEX.fullmatch(ref) and ".." not in Path(path).parts and not Path(path).is_absolute(),"Invalid file ref")
        f=self.call("contents/"+urllib.parse.quote(path,safe="/")+"?ref="+ref)
        require(f["type"]=="file" and HEX.fullmatch(f["sha"]),"Not a file")
        if f.get("encoding")!="base64":f=self.call("git/blobs/"+f["sha"])
        data=base64.b64decode(f["content"]);require(blob(data)==f["sha"],"File blob mismatch")
        return data
    def save_recovery(self,id,parent,path,data):
        require(self.repo==PRIVATE and ID.fullmatch(id),"Private recovery only")
        ref="heads/recovery/direct-"+id
        # Write exact bytes to a private immutable recovery ref before main update.
        for attempt in range(5):
            try:
                o=self.call("git/blobs","POST",{"content":base64.b64encode(data).decode(),"encoding":"base64"})
                require(o["sha"]==blob(data),"Recovery blob mismatch")
                prior=self.call("git/commits/"+parent)
                tree=self.call("git/trees","POST",{"base_tree":prior["tree"]["sha"],"tree":[{"path":path,"mode":"100644","type":"blob","sha":o["sha"]}]})
                c=self.call("git/commits","POST",{"message":"Preserve original private capture for recovery","tree":tree["sha"],"parents":[parent]})
                try:self.call("git/refs","POST",{"ref":"refs/"+ref,"sha":c["sha"]})
                except urllib.error.HTTPError as e:
                    if e.code!=422:raise
                existing=self.call("git/ref/"+ref)["object"]["sha"]
                require(self.read(path,existing)==data,"Recovery ref differs; never overwrite")
                return existing
            except (OSError,ValueError,KeyError):
                if attempt==4:raise
                time.sleep(2**attempt)
    def commit(self,parent,files):
        require(self.head()==parent,"Private archive advanced; recover, do not overwrite")
        prior=self.call("git/commits/"+parent);entries=[]
        for path,data in files.items():
            o=self.call("git/blobs","POST",{"content":base64.b64encode(data).decode(),"encoding":"base64"})
            require(o["sha"]==blob(data),"Written blob mismatch")
            entries.append({"path":path,"mode":"100644","type":"blob","sha":o["sha"]})
        tree=self.call("git/trees","POST",{"base_tree":prior["tree"]["sha"],"tree":entries})
        c=self.call("git/commits","POST",{"message":"Complete verified protected reading atomically","tree":tree["sha"],"parents":[parent]})
        require(self.head()==parent,"Private archive changed during staging")
        self.call("git/refs/heads/main","PATCH",{"sha":c["sha"],"force":False})
        # PATCH is issued exactly once. Retry only readback of that exact commit,
        # because GitHub may briefly serve the previous ref or stale file bytes.
        # Never accept an unrelated head or persistent mismatch, and never redraw.
        for attempt in range(5):
            try: observed=self.head()
            except (OSError,ValueError,KeyError):
                if attempt==4:raise CommitHeadReadbackError("Atomic commit head unavailable")
            else:
                if observed==c["sha"]:break
                if observed!=parent:raise CommitConcurrentHeadError("Private archive advanced after publication")
                if attempt==4:raise CommitHeadReadbackError("Atomic commit head not confirmed")
            time.sleep(2**attempt)
        for p,data in files.items():
            for attempt in range(5):
                try:
                    if self.read(p,c["sha"])==data:break
                except (OSError,ValueError,KeyError):
                    pass
                if attempt==4:raise CommitFileReadbackError("Atomic file readback not confirmed")
                time.sleep(2**attempt)
        return c["sha"]

def context(public):
    require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==PUBLIC
            and os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_WORKFLOW_REF")==PUBLIC+"/.github/workflows/protected-archive-worker.yml@refs/heads/main"
            and os.environ.get("PROTECTED_ARCHIVE_WORKER_ENABLED")=="true","Worker disabled")
    b=public.call("branches/main")
    require(b["protected"] is True and b["commit"]["sha"]==os.environ.get("GITHUB_SHA"),"Protected code must be current")

def run_silent(args):
    env=os.environ.copy();env.pop("TAROT_ARCHIVE_TOKEN",None)
    r=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False,env=env)
    require(r.returncode==0,"Private processing command failed; no redraw")
    return r.stdout

def process(q,private):
    ref=q["privateCommit"];id=q["id"]
    require(private.head()==ref,"Private request not current; recover original")
    m=private.call("")
    require(m["private"] is True and m["full_name"]==PRIVATE,"Archive target must be private")
    request_path=f"draw-v2/processing-requests/{id}.json"
    raw=private.read(request_path,ref)
    require(blob(raw)==q["manifestBlob"],"Private processing manifest changed")
    manifest=json.loads(raw)
    require(set(manifest)=={"id","date","receiptBlob","registrationBlob","submissionBlob"}
            and manifest["id"]==id and re.fullmatch(r"\d{4}-\d{2}-\d{2}",manifest["date"])
            and all(HEX.fullmatch(manifest[k]) for k in ("receiptBlob","registrationBlob","submissionBlob")),"Bad private manifest")
    date=manifest["date"];src=f"execution-inventory/{date}/{id}"
    names={f"{src}/decrypted-exact.json":"receiptBlob",f"draw-v2/registrations/{id}-final.json":"registrationBlob",
           f"{src}/submission.json":"submissionBlob"}
    with tempfile.TemporaryDirectory(prefix="tarot-private-worker-") as tmp:
        root=Path(tmp)/"private";root.mkdir(mode=0o700)
        def put(path,data):
            p=root/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data);return p
        pins=json.loads((SELF/"private-pins.json").read_text())
        for path,pin in pins.items():
            data=private.read(path,ref);require(blob(data)==pin,"Private engine/config differs from reviewed pins");put(path,data)
        for path,k in names.items():
            data=private.read(path,ref);require(blob(data)==manifest[k],"Private input blob changed");put(path,data)
        receipt=root/f"{src}/decrypted-exact.json";reg=root/f"draw-v2/registrations/{id}-final.json";sub=root/f"{src}/submission.json"
        receipt_json=json.loads(receipt.read_bytes()); require(receipt_json["trace"]["id"]==id and datetime.fromisoformat(receipt_json["trace"]["start"]).astimezone(ZoneInfo("America/Los_Angeles")).date().isoformat()==date,"Receipt date or ID mismatch")
        registry_path="draw-v2/request-authorizations.json";registry=put(registry_path,private.read(registry_path,ref))
        state=json.loads(registry.read_bytes())["requests"].get(json.loads(reg.read_bytes())["authorizationKey"],{})
        require(state.get("id")==id and state.get("state")=="captured","No captured authorization or already archived")
        registration=json.loads(reg.read_bytes())
        if registration.get("transport")=="protected-direct-private-v4":
            original=private.read(f"draw-v2/registrations/{id}/registration.json",ref)
            require(json.loads(original)==registration,"Original direct registration changed")
            require(blob(original)==receipt_json["metadata"]["registrationBlob"],"Direct registration digest mismatch")
            meta=receipt_json["metadata"]
            reservation_name="reservation.json"
            if "recoveryAuthorizationBlob" in meta:
                prefix=f"draw-v2/direct-captures/{id}/"
                authorization=private.read(prefix+"recovery-authorization.json",ref)
                require(blob(authorization)==state["recoveryAuthorizationBlob"]==meta["recoveryAuthorizationBlob"],"Recovery authorization mismatch")
                auth=json.loads(authorization)
                require(auth["id"]==id and auth["registrationBlob"]==blob(original)
                        and auth["originalReservationBlob"]==state["originalReservationBlob"]==meta["originalReservationBlob"]
                        and auth["pins"]==state["recoveryPins"],"Recovery provenance mismatch")
                require(blob(private.read(prefix+"reservation.json",ref))==auth["originalReservationBlob"]
                        and blob(private.read(prefix+"failure-observation.json",ref))==auth["failureObservationBlob"],"Original failure history changed")
                reservation_name="reservation-recovery.json"
            reservation=private.read(f"draw-v2/direct-captures/{id}/"+reservation_name,ref)
            require(blob(reservation)==state["reservationBlob"]==receipt_json["metadata"]["reservationBlob"],"Direct reservation digest mismatch")
            require(json.loads(reservation)["github"]==receipt_json["metadata"]["github"],"Direct reservation context mismatch")
            require(private.read(f"draw-v2/direct-captures/{id}/receipt.json",ref)==receipt.read_bytes(),"Staged receipt differs from private original")
        for path in ("data/reading-ledger-v2/manifest.json","data/analytics-v1/retrieval-index.json","reports/latest-cumulative.json"):put(path,private.read(path,ref))
        pointer=json.loads((root/"reports/latest-cumulative.json").read_bytes());cp=pointer["path"]
        require(re.fullmatch(r"reports/cumulative-[A-Za-z0-9_-]+\.json",cp),"Invalid checkpoint path");put(cp,private.read(cp,ref))
        ledger=json.loads((root/"data/reading-ledger-v2/manifest.json").read_bytes())
        for seg in ledger["segments"]:
            path=seg["path"]
            if path.startswith(f"data/reading-ledger-v2/segments/{date}/"):
                require(re.fullmatch(r"data/reading-ledger-v2/segments/\d{4}-\d{2}-\d{2}/[A-Za-z0-9_-]+\.json",path),"Bad segment path")
                put(path,private.read(path,ref))
        # All substantive inputs and outputs stay inside the restricted temp directory.
        out=Path(tmp)/"completion";db=Path(tmp)/"qa.sqlite";delta=Path(tmp)/"delta"
        run_silent(["node",str(root/"draw-v2/engine/bridge/private-completion.mjs"),"primary-worker","complete",str(receipt),
                    str(root/"draw-v2/engine/production/config/TRACK105-v1.json"),str(reg),str(out),str(db),str(sub),str(registry)])
        archive=out/"archive.json";ap=f"readings/{date}/{id}.json";data=archive.read_bytes();a=json.loads(data)
        require(a["id"]==id and a["historicalLedgerEligible"] is True and a["externalVerification"]["receiptProvenance"] in ("protected_job_log_v1","protected_direct_job_log_v4"),"Completion proof wrong")
        put(ap,data)
        run_silent(["python3",str(root/"draw-v2/append_private_ledger.py"),"--root",str(root),"--archive",ap,"--archive-blob",blob(data),
                    "--out",str(delta),"--checkpoint",cp,"--receipt",str(receipt),"--protected-worker"])
        files={str(p.relative_to(delta)):p.read_bytes() for p in delta.rglob("*") if p.is_file()};files[ap]=data
        expected={registry_path,ap,f"data/reading-ledger-v2/segments/{date}/{id}.json",
                  "data/reading-ledger-v2/manifest.json","data/analytics-v1/retrieval-index.json",
                  f"reports/cumulative-{id}.json","reports/latest-cumulative.json",f"reports/daily-wave-{date}-through-{id}.json"}
        require(set(files)==expected,"Unexpected archive transaction shape")
        return private.commit(ref,files)

def main():
    try:
        public=Api(PUBLIC,os.environ.get("GITHUB_TOKEN",""));context(public)
        private=Api(PRIVATE,os.environ.get("TAROT_ARCHIVE_TOKEN",""))
        q=event_request(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()))
        sha=process(q,private);print(json.dumps({"id":q["id"],"state":"archived","privateCommit":sha}))
    except Exception:
        # Errors can contain personal data or credentials. Never print them publicly.
        print("Protected private processing stopped; recover original request, no redraw.")
        raise SystemExit(1)
if __name__=="__main__":main()
