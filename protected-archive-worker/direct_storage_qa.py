"""Hosted synthetic capture transaction on an isolated private ref. No primary RNG."""
import os,json,hashlib,urllib.error,base64
from pathlib import Path
from worker import Api,PUBLIC,PRIVATE,require,blob
from direct_capture import load_runner,encode,capture,sha,TRANSPORT,PIN
REG="draw-v2/request-authorizations.json"
class Isolated(Api):
    def __init__(self,token,ref):
        super().__init__(PRIVATE,token);self.ref=ref
    def head(self):return self.call("git/ref/heads/"+self.ref)["object"]["sha"]
    def commit(self,parent,files):
        require(self.head()==parent,"QA ref changed")
        prior=self.call("git/commits/"+parent);entries=[]
        for path,data in files.items():
            o=self.call("git/blobs","POST",{"content":base64.b64encode(data).decode(),"encoding":"base64"})
            require(o["sha"]==blob(data),"QA blob mismatch")
            entries.append({"path":path,"mode":"100644","type":"blob","sha":o["sha"]})
        tree=self.call("git/trees","POST",{"base_tree":prior["tree"]["sha"],"tree":entries})
        c=self.call("git/commits","POST",{"message":"Isolated synthetic QA transaction","tree":tree["sha"],"parents":[parent]})
        require(self.head()==parent,"QA lease changed")
        self.call("git/refs/heads/"+self.ref,"PATCH",{"sha":c["sha"],"force":False})
        require(self.head()==c["sha"],"QA ref readback")
        for p,data in files.items():require(self.read(p,c["sha"])==data,"QA file readback")
        return c["sha"]
def main():
    phase="preflight"
    def progress(p):
        nonlocal phase
        phase=p
        print("Synthetic phase: "+p,flush=True)
    try:
        public=Api(PUBLIC,os.environ["GITHUB_TOKEN"])
        b=public.call("branches/main")
        require(b["protected"] and b["commit"]["sha"]==os.environ["GITHUB_SHA"],"Stale code")
        private=Api(PRIVATE,os.environ["TAROT_ARCHIVE_TOKEN"])
        require(private.call("")["private"] is True,"Private required")
        parent=private.head()
        id="D2-"+hashlib.sha256(("full-synthetic:"+os.environ["GITHUB_RUN_ID"]).encode()).hexdigest()[:32]
        ref="qa/direct-full-"+id
        q=Isolated(os.environ["TAROT_ARCHIVE_TOKEN"],ref)
        q.call("git/refs","POST",{"ref":"refs/heads/"+ref,"sha":parent})
        registry=json.loads(q.read(REG,parent))
        key=sha(("external-draw:"+id).encode())
        root=Path(__file__).resolve().parent.parent
        pins={k:blob((root/p).read_bytes()) for k,p in [("workerBlob","protected-archive-worker/direct_capture.py"),("entryBlob","protected-archive-worker/direct_entry.py"),("workflowBlob",".github/workflows/protected-direct-capture.yml")]}
        registry["requests"][key]={"id":id,"state":"reserved","transport":TRANSPORT,**pins}
        path=f"draw-v2/registrations/{id}/registration.json"
        intent=encode({"id":id,"authorizationKey":key,"transport":TRANSPORT,"runnerBlob":PIN,"drawType":"primary","historicalLedgerEligible":True,"explicitUserRequest":"ISOLATED SYNTHETIC QA ONLY",**pins})
        phase="synthetic_registration"
        staged=q.commit(parent,{REG:encode(registry),path:intent})
        runner,source=load_runner(root)
        original=runner.trace
        calls=[]
        def fixture(request):
            calls.append(request["id"])
            return original({**request,"mode":"synthetic"})
        runner.trace=fixture
        request={"id":id,"privateCommit":staged,"registrationBlob":blob(intent)}
        result=capture(q,request,1,runner,source,{"synthetic":True},progress)
        raw=q.read(f"draw-v2/direct-captures/{id}/receipt.json",q.head())
        require(result["state"]=="captured" and json.loads(raw)["trace"]["cardCount"]==105 and blob(raw)==result["receiptBlob"],"QA capture mismatch")
        phase="duplicate_rejection"
        try:capture(q,{**request,"privateCommit":q.head()},1,runner,source,{"synthetic":True},progress)
        except ValueError:pass
        else:raise ValueError("Duplicate accepted")
        require(len(calls)==1 and private.head()==parent,"Unexpected draw or main change")
        print(json.dumps({"fullSyntheticCaptureQA":"passed","cards":105,"liveDraws":0,"privateMainUnchanged":True,"isolatedCommit":q.head(),"receiptBlob":blob(raw)}))
    except Exception as e:
        print(json.dumps({"fullSyntheticCaptureQA":"failed","phase":phase,"exceptionType":type(e).__name__,"httpStatus":e.code if isinstance(e,urllib.error.HTTPError) else None}))
        raise SystemExit(1)
if __name__=="__main__":main()
