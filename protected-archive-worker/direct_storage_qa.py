"""Fixed synthetic trace, actual private Git API, no primary RNG or main mutation."""
import os,json,hashlib,urllib.error
from pathlib import Path
from worker import Api,PUBLIC,PRIVATE,require,blob
from direct_capture import load_runner,encode
def main():
    phase="preflight"
    try:
        public=Api(PUBLIC,os.environ["GITHUB_TOKEN"])
        b=public.call("branches/main")
        require(b["protected"] and b["commit"]["sha"]==os.environ["GITHUB_SHA"],"Stale code")
        private=Api(PRIVATE,os.environ["TAROT_ARCHIVE_TOKEN"])
        require(private.call("")["private"] is True,"Private required")
        parent=private.head()
        id="D2-"+hashlib.sha256(("synthetic-storage:"+os.environ["GITHUB_RUN_ID"]).encode()).hexdigest()[:32]
        runner,source=load_runner(Path(__file__).resolve().parent.parent)
        phase="synthetic_trace"
        trace=runner.trace({"id":id,"mode":"synthetic"})
        require(trace["cardCount"]==105 and not trace["failed"],"Bad fixture")
        data=encode({"trace":trace,"historicalLedgerEligible":False,"synthetic":True})
        path=f"draw-v2/qa/direct-storage/{id}.json"
        phase="real_private_recovery"
        ref=private.save_recovery(id,parent,path,data)
        require(private.read(path,ref)==data,"Readback failed")
        phase="idempotent_recovery"
        require(private.save_recovery(id,parent,path,data)==ref,"Recovery changed")
        require(private.head()==parent,"Private main changed")
        print(json.dumps({"syntheticStorageQA":"passed","cards":105,"privateMainUnchanged":True,"liveDraws":0,"privateRecoveryCommit":ref,"receiptBlob":blob(data)}))
    except Exception as e:
        print(json.dumps({"syntheticStorageQA":"failed","phase":phase,"exceptionType":type(e).__name__,"httpStatus":e.code if isinstance(e,urllib.error.HTTPError) else None}))
        raise SystemExit(1)
if __name__=="__main__":main()
