"""One-time isolated hosted QA; no real history writes, RNG, or public plaintext."""
import base64,json,math,os,subprocess,tempfile
from pathlib import Path
from worker import Api, PUBLIC, PRIVATE, blob, require, SELF
QA_COMMIT="3a17acf507f9f33310a8297544087a8ec145ee9e"
QA_PATH="draw-v2/qa/hosted-replay/"
STAGE="initialization"
def stage(name):
    global STAGE
    STAGE=name
def passed():
    print("PASS: "+STAGE,flush=True)
def main():
    require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==PUBLIC and os.environ.get("GITHUB_REF")=="refs/heads/main"
            and os.environ.get("GITHUB_WORKFLOW_REF")==PUBLIC+"/.github/workflows/hosted-archive-replay-qa.yml@refs/heads/main"
            and os.environ.get("GITHUB_EVENT_NAME")=="issues" and os.environ.get("GITHUB_ACTOR")=="tcannon06","context")
    stage("protected_public_head")
    public=Api(PUBLIC,os.environ["PUBLIC_TOKEN"])
    b=public.call("branches/main")
    require(b["protected"] is True and b["commit"]["sha"]==os.environ["GITHUB_SHA"],"head")
    passed()
    stage("private_qa_source")
    private=Api(PRIVATE,os.environ["TAROT_ARCHIVE_TOKEN"])
    m=private.call("")
    require(m["private"] is True and m["full_name"]==PRIVATE,"private target")
    before=private.head()
    require(private.call("git/ref/heads/qa/hosted-archive-replay-v1")["object"]["sha"]==QA_COMMIT,"QA source changed")
    passed()
    with tempfile.TemporaryDirectory(prefix="isolated-archive-qa-") as d:
        root=Path(d)
        def put(p,data):
            t=root/p;t.parent.mkdir(parents=True,exist_ok=True);t.write_bytes(data);return t
        stage("pinned_code_and_synthetic_fixture")
        pins=json.loads((SELF/"private-pins.json").read_text())
        for p,expected in pins.items():
            data=private.read(p,QA_COMMIT)
            require(blob(data)==expected,"pin mismatch")
            put(p,data)
        receipt=put("receipt.json",private.read(QA_PATH+"receipt.json",QA_COMMIT))
        sub=put("submission.json",private.read(QA_PATH+"submission.json",QA_COMMIT))
        expected=json.loads(private.read(QA_PATH+"expected.json",QA_COMMIT))
        r=json.loads(receipt.read_bytes())
        require(r["metadata"]["synthetic"] is True and r["metadata"]["mode"]=="synthetic" and r["trace"]["cardCount"]==105,"not synthetic")
        passed()
        stage("canonical_scoring_replay")
        env={k:v for k,v in os.environ.items() if k not in ("TAROT_ARCHIVE_TOKEN","PUBLIC_TOKEN","GITHUB_TOKEN")}
        # Explicit synthetic harness; never bypass the production bridge context guard.
        out=root/"out"
        cmd=["node",str(SELF/"synthetic_replay.mjs"),str(root)]
        result=subprocess.run(cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False,timeout=90)
        require(result.returncode==0,"replay failed")
        actual=json.loads(result.stdout)
        require(actual.keys()==expected.keys(),"summary shape")
        for k,v in expected.items():
            require(math.isclose(actual[k],v,rel_tol=1e-12,abs_tol=1e-12) if type(v) is float else actual[k]==v,"score mismatch")
        raw=(out/"archive.json").read_bytes();a=json.loads(raw)
        require(a["historicalLedgerEligible"] is False and a["kind"]=="synthetic-transport-replay","eligibility")
        require(len(a["presentation"]["sections"])==11 and sum(len(s["rows"]) for s in a["presentation"]["sections"])==105,"presentation")
        passed()
        stage("isolated_private_archive_commit")
        run=str(int(os.environ["GITHUB_RUN_ID"]))+"-"+str(int(os.environ.get("GITHUB_RUN_ATTEMPT","1")))
        ref="qa/hosted-archive-result-"+run
        parent=private.call("git/commits/"+QA_COMMIT)
        path=QA_PATH+"result-"+run+".json"
        ob=private.call("git/blobs","POST",{"content":base64.b64encode(raw).decode(),"encoding":"base64"})
        require(ob["sha"]==blob(raw),"archive blob mismatch")
        tree=private.call("git/trees","POST",{"base_tree":parent["tree"]["sha"],"tree":[{"path":path,"mode":"100644","type":"blob","sha":ob["sha"]}]})
        commit=private.call("git/commits","POST",{"message":"Hosted synthetic replay only; excluded from historical ledger","tree":tree["sha"],"parents":[QA_COMMIT]})["sha"]
        private.call("git/refs","POST",{"ref":"refs/heads/"+ref,"sha":commit})
        require(private.call("git/ref/heads/"+ref)["object"]["sha"]==commit and private.read(path,commit)==raw,"archive readback")
        passed()
        stage("historical_main_unchanged")
        require(private.head()==before,"main advanced")
        passed()
        print("PASS: 105 synthetic cards, 11 spreads, exact score parity, isolated private archive readback; zero live draws.")
if __name__=="__main__":
    try:main()
    except Exception:
        print("FAIL: "+STAGE,flush=True)
        raise SystemExit(1)
