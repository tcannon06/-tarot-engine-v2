"""Protected variable-size supplemental and full-parent clarifier capture.
Private inputs/receipts only. No local RNG fallback, no automatic repeat.
"""
import hashlib
import json
import os
import re
import secrets
import urllib.error
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from worker import Api, PUBLIC, PRIVATE, require, HEX, read_many
from direct_capture import ID, PIN, blob, sha, encode, load_runner, terminal

ROOT=Path(__file__).resolve().parent.parent
WORKFLOW=".github/workflows/protected-supplementary-capture.yml"
TRANSPORT="protected-supplementary-private-v1"
REGISTRY="draw-v2/request-authorizations.json"
CATALOG="definitions/supplemental-spread-index-v1.json"
LEGACY_INDEX="draw-v2/supplementary-legacy-deck-index-v1.json"
ACTIVE="draw-v2/active-transport.json"
READING_ID=re.compile(r"(?:CL|SUP)[A-Za-z0-9_-]{1,95}")
ARCHIVE_PATH=re.compile(r"readings/\d{4}-\d{2}-\d{2}/[A-Za-z0-9_-]+\.json")

def now():return datetime.now(ZoneInfo("America/Los_Angeles")).isoformat()

def parse(event):
    i=event.get("issue",{})
    require(event.get("action")=="opened" and event.get("repository",{}).get("full_name")==PUBLIC
            and event.get("sender",{}).get("login")=="tcannon06" and i.get("user",{}).get("login")=="tcannon06"
            and i.get("author_association")=="OWNER","Wrong supplementary event")
    def unique(pairs):
        d={}
        for k,v in pairs:
            require(k not in d,"Duplicate key");d[k]=v
        return d
    raw=i.get("body")
    require(isinstance(raw,str) and len(raw)<512,"Opaque request only")
    q=json.loads(raw,object_pairs_hook=unique)
    require(isinstance(q,dict) and set(q)=={"id","privateCommit","registrationBlob"}
            and ID.fullmatch(q["id"]) and HEX.fullmatch(q["privateCommit"]) and HEX.fullmatch(q["registrationBlob"])
            and i["title"]=="Tarot supplementary request "+q["id"],"Invalid request")
    return q,i["number"]

def questions(rows):
    require(isinstance(rows,list) and 0<len(rows)<=78,"Invalid positions")
    result=[]
    for j,p in enumerate(rows,1):
        require(type(p["position"]) is int and p["position"]==j
                and isinstance(p["question"],str) and p["question"].strip(),"Invalid ordered question")
        result.append({"position":j,"question":p["question"]})
    return result

# Immutable catalog from before the unapproved new-question submissions.
# Contains only existing definitions and explicitly approved fixed variants.
APPROVAL_BASELINE="ee3f926031f2e5c51ec8c56f87248ab876abc2b6"

def require_question_approval(d,legacy):
    """Check exact question version; a topic/draw request is not approval."""
    require(d.get("questionApproval") not in ("pending_explicit_user_approval","not_obtained"),
            "Question approval pending")
    prior=legacy.get(d["spread"])
    if prior is not None and not prior.get("requiresVersionResolution") and not prior.get("dateSpecific"):
        if (questions(d["positions"])==questions(prior["positions"])
                and d["cardCount"]==prior["cardCount"] and d["source"]==prior["source"]):
            return
    a=d.get("questionApprovalEvidence")
    require(isinstance(a,dict) and a.get("kind")=="explicit_user_question_approval"
            and a.get("spread")==d["spread"] and a.get("positions")==questions(d["positions"])
            and isinstance(a.get("approvalMessage"),str) and a["approvalMessage"].strip()
            and isinstance(a.get("proposalMessage"),str) and a["proposalMessage"].strip()
            and isinstance(a.get("approvedAt"),str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}T.+(?:[+-]\d{2}:\d{2}|Z)",a["approvedAt"]),
            "Exact new or changed questions require explicit approval evidence")

def absent(call):
    try:call()
    except urllib.error.HTTPError as e:
        if e.code==404:return True
        raise
    return False

def prepare(reg,private,ref,deck,registry,active):
    """Validate exact questions and deck availability before reserving."""
    rid=reg["readingId"];mode=reg["mode"];selected=reg["spreads"]
    require(isinstance(selected,list) and 0<len(selected)<=30,"Invalid batch size")
    require(len({s["spread"] for s in selected})==len(selected),"Duplicate spread")
    require(sum(len(questions(s["positions"])) for s in selected)<=500,"Too many positions")
    plan=[]
    if mode=="supplemental":
        raw=private.read(CATALOG,ref)
        require(blob(raw)==reg["catalogBlob"],"Definition catalog mismatch")
        catalog=json.loads(raw);defs={d["spread"]:d for d in catalog["spreads"]}
        baseline=json.loads(private.read(CATALOG,APPROVAL_BASELINE))
        legacy={d["spread"]:d for d in baseline["spreads"]}
        require(len(defs)==len(catalog["spreads"]),"Duplicate definition")
        for i,s in enumerate(selected,1):
            d=defs[s["spread"]]
            require(not d.get("requiresVersionResolution") and not d.get("dateSpecific"),"Resolve variant before capture")
            require(s["positions"]==questions(d["positions"]) and len(s["positions"])==d["cardCount"],"Wrong definition")
            require(s["definitionSource"]==d["source"],"Definition source mismatch")
            require_question_approval(d,legacy)
            plan.append({"spread":s["spread"],"deckSession":rid+"-D"+str(i),
                         "positions":s["positions"],"remaining":list(deck)})
    else:
        # Initial production scope: complete canonical Standard 11 clarifier batch.
        # Do not guess a missing prior-deck history or support a second round yet.
        pp=reg["parentPath"]
        require(isinstance(pp,str) and ARCHIVE_PATH.fullmatch(pp),"Invalid parent path")
        raw=private.read(pp,ref)
        require(blob(raw)==reg["parentBlob"],"Parent blob mismatch")
        parent=json.loads(raw)
        require(parent["id"]==reg["parent"] and parent.get("historicalLedgerEligible") is True
                and parent["externalVerification"]["status"]=="external_verified","Original parent must be verified")
        original=parent["completed"]["body"]["records"]
        require(len(original)==len(selected)==11 and sum(len(s["positions"]) for s in original)==105,"Full Standard 11 only")
        # Parent is bound to its completed primary authorization, not just a JSON claim.
        original_auth=[v for v in registry["requests"].values() if v["id"]==parent["id"]]
        require(len(original_auth)==1 and original_auth[0]["state"]=="completed"
                and original_auth[0]["transport"] in ("protected-direct-private-v4","protected-issue-v3")
                and original_auth[0]["archiveBlob"]==reg["parentBlob"],"Parent authorization mismatch")
        raw_index=private.read(LEGACY_INDEX,ref)
        require(blob(raw_index)==active["legacyDeckIndexBlob"]==reg["legacyDeckIndexBlob"],"Legacy deck index changed")
        index=json.loads(raw_index)
        require(index["schema"]=="supplementary-legacy-deck-index-v1","Invalid legacy deck index")
        old=index["parents"].get(parent["id"])
        history=[]
        if old is not None:
            require(old["state"]=="reconciled" and old["archiveBlob"]==reg["parentBlob"],"Historical parent deck requires review")
            history.extend(old["receipts"])
        for v in registry["requests"].values():
            if v.get("parent")!=parent["id"] or v["id"]==reg["id"]:continue
            require(v["state"]=="completed" and v["transport"]==TRANSPORT
                    and ID.fullmatch(v["id"]) and HEX.fullmatch(v["receiptBlob"]),"Unresolved prior clarifier")
            history.append({"path":f'draw-v2/supplementary-captures/{v["id"]}/receipt.json',"blob":v["receiptBlob"],"readingId":v["readingId"]})
        require(len({h["path"] for h in history})==len(history),"Duplicate prior receipt")
        consumed={p["deckSession"]:{x["card"] for x in p["positions"]} for p in original}
        require(len(consumed)==11,"Repeated parent deck")
        prior=read_many(private,[h["path"] for h in history],ref)
        for h in history:
            raw_prior=prior[h["path"]]
            require(blob(raw_prior)==h["blob"],"Prior receipt changed")
            t=json.loads(raw_prior)["trace"]
            require(t["id"]==h["readingId"] and t["parent"]==parent["id"]
                    and not t.get("failed",False) and len(t["results"])==11 and t["cardCount"]==105,"Invalid prior trace")
            for p,row in zip(original,t["results"]):
                n=len(p["positions"])
                require(row["spread"]==p["spread"] and row["deckSession"]==p["deckSession"]
                        and len(row["cards"])==n,"Prior deck geometry mismatch")
                used=consumed[p["deckSession"]]
                for j,card,o in row["cards"]:
                    require(type(j) is int and 1<=j<=n and card in deck and o in ("U","R")
                            and card not in used,"Prior deck overlap")
                    used.add(card)
                require([a[0] for a in row["cards"]]==list(range(1,n+1)),"Prior position mismatch")
        for p,s in zip(original,selected):
            require(s["spread"]==p["spread"] and s["positions"]==questions(p["positions"])
                    and s["parentReadingId"]==p["readingId"] and s["deckSession"]==p["deckSession"],"Parent position/deck mismatch")
            used=[x["card"] for x in p["positions"]]
            require(len(set(used))==len(used) and set(used)<=set(deck),"Invalid parent deck")
            remaining=[c for c in deck if c not in consumed[p["deckSession"]]]
            require(len(remaining)>=len(used),"Original deck exhausted")
            plan.append({"spread":p["spread"],"deckSession":p["deckSession"],
                         "positions":s["positions"],"remaining":remaining})
    return plan

def draw_trace(reg,plan,rng):
    """Injected RNG is used only after a durable reservation. Preserve partial selection on failure."""
    t={"id":reg["readingId"],"start":now(),"results":[]}
    if reg["mode"]=="clarifier":t["parent"]=reg["parent"]
    partial=None
    try:
        for s in plan:
            n=len(s["positions"]);selected=rng.sample(s["remaining"],n)
            partial={"spread":s["spread"],"selectedCards":selected,"orientationsAssigned":[]}
            require(len(set(selected))==n and set(selected)<=set(s["remaining"]),"Invalid selection")
            row={"spread":s["spread"],"deckSession":s["deckSession"],"remainingBefore":len(s["remaining"]),"cards":[]}
            for j,c in enumerate(selected,1):
                o="R" if rng.getrandbits(1) else "U"
                row["cards"].append([j,c,o]);partial["orientationsAssigned"].append(o)
            t["results"].append(row);partial=None
        t.update(cardCount=sum(len(r["cards"]) for r in t["results"]),failed=False,end=now())
    except BaseException as e:
        t.update(cardCount=sum(len(r["cards"]) for r in t["results"]),failed=True,partialSelection=partial,errorType=type(e).__name__,end=now())
    return t

def capture(private,q,issue_number,runner,deck_source,source,github,pins,rng_factory=secrets.SystemRandom,progress=lambda x:None):
    id=q["id"];ref=q["privateCommit"];prefix=f"draw-v2/supplementary-captures/{id}/"
    require(private.head()==ref,"Private checkpoint advanced")
    require(blob(deck_source.encode())==PIN and len(set(runner.DECK))==78,"Pinned deck changed")
    require(blob(source.encode())==pins["captureBlob"],"Capture code pin changed")
    files=read_many(private,[REGISTRY,prefix+"registration.json",ACTIVE],ref)
    active=json.loads(files[ACTIVE])["supplementaryCapture"]
    require(active["status"]=="enabled_synthetic_verified" and active["pins"]==pins,"Supplementary route not activated")
    raw=files[prefix+"registration.json"];reg=json.loads(raw)
    registry=json.loads(files[REGISTRY]);key=sha(("external-draw:"+id).encode());entry=registry["requests"].get(key,{})
    require(blob(raw)==q["registrationBlob"]==entry.get("registrationBlob"),"Registration digest mismatch")
    require(reg["id"]==id and reg["authorizationKey"]==key and READING_ID.fullmatch(reg["readingId"])
            and reg["mode"] in ("supplemental","clarifier") and reg["transport"]==TRANSPORT
            and reg["historicalLedgerEligible"] is False and reg["explicitUserRequest"].strip()
            and reg["pins"]==pins and entry.get("pins")==pins and entry.get("readingId")==reg["readingId"]
            and entry.get("id")==id and entry.get("transport")==TRANSPORT and entry.get("state")=="reserved",
            "Invalid registered supplementary intent")
    require(entry.get("parent")==reg.get("parent"),"Parent registration mismatch")
    require(all(k==key or terminal(private,v,ref) for k,v in registry["requests"].items()),"Outstanding request")
    require(absent(lambda:private.read(prefix+"reservation.json",ref))
            and absent(lambda:private.read(prefix+"receipt.json",ref))
            and absent(lambda:private.call("git/ref/heads/recovery/direct-"+id)),"Existing attempt; recover, never redraw")
    progress("definition_and_deck_validation")
    plan=prepare(reg,private,ref,runner.DECK,registry,active)
    require(sum(len(s["positions"]) for s in plan)==reg["expectedCards"],"Count changed")
    reservation=encode({"id":id,"registrationBlob":blob(raw),"issueNumber":issue_number,"github":github,
                        "state":"executing","readingId":reg["readingId"],"mode":reg["mode"]})
    entry.update(state="executing",issueNumber=issue_number,reservationBlob=blob(reservation))
    progress("reservation_write")
    reserved=private.commit(ref,{REGISTRY:encode(registry),prefix+"reservation.json":reservation})
    # Api.commit verifies the exact ref and every file; no duplicated confirmation.
    progress("rng")
    trace=draw_trace(reg,plan,rng_factory())
    progress("receipt_serialization")
    receipt=encode({"trace":trace,"executionOutput":json.dumps(trace,separators=(",",":"),ensure_ascii=False),
                    "pythonCode":source,"deckSource":deck_source,"metadata":{"id":id,"mode":reg["mode"],"synthetic":False,
                    "transport":TRANSPORT,"pins":pins,"registrationBlob":blob(raw),
                    "reservationBlob":blob(reservation),"github":github}})
    path=prefix+"receipt.json"
    progress("private_recovery_write")
    private.save_recovery(id,reserved,path,receipt)
    progress("receipt_commit")
    entry.update(state="failed_preserved" if trace["failed"] else "captured",receiptBlob=blob(receipt))
    committed=private.commit(reserved,{REGISTRY:encode(registry),path:receipt})
    return {"id":id,"privateCommit":committed,"receiptBlob":blob(receipt),"receiptSha256":sha(receipt),"state":entry["state"]}

def main():
    phase="preflight"
    def progress(v):
        nonlocal phase
        phase=v;print("Supplementary phase: "+v,flush=True)
    try:
        require(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==PUBLIC
                and os.environ.get("GITHUB_REF")=="refs/heads/main" and os.environ.get("GITHUB_WORKFLOW_REF")==PUBLIC+"/"+WORKFLOW+"@refs/heads/main"
                and os.environ.get("GITHUB_EVENT_NAME")=="issues" and os.environ.get("PROTECTED_ARCHIVE_WORKER_ENABLED")=="true","Inactive")
        public=Api(PUBLIC,os.environ.get("GITHUB_TOKEN",""));private=Api(PRIVATE,os.environ.get("TAROT_ARCHIVE_TOKEN",""))
        b=public.call("branches/main");m=private.call("")
        require(b["protected"] is True and b["commit"]["sha"]==os.environ["GITHUB_SHA"] and m["private"] is True and m["full_name"]==PRIVATE,"Wrong protected context")
        q,number=parse(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()))
        runner,deck_source=load_runner(ROOT);source=Path(__file__).read_text()
        pins={"workflowBlob":blob((ROOT/WORKFLOW).read_bytes()),"captureBlob":blob(source.encode()),
              "workerBlob":blob((ROOT/"protected-archive-worker/worker.py").read_bytes()),"deckBlob":PIN}
        github={k:os.environ[k] for k in ("GITHUB_REPOSITORY","GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_SHA","GITHUB_WORKFLOW_REF")}
        result=capture(private,q,number,runner,deck_source,source,github,pins,progress=progress)
        print(json.dumps({"supplementaryReceiptEvidenceV1":result},separators=(",",":")),flush=True)
        require(result["state"]=="captured","Failed selection preserved")
    except Exception as e:
        print(json.dumps({"supplementaryFailure":{"phase":phase,"exceptionType":type(e).__name__,"httpStatus":e.code if isinstance(e,urllib.error.HTTPError) else None}}),flush=True)
        print("Supplementary capture stopped; reconcile original ID. No automatic retry.")
        raise SystemExit(1)
if __name__=="__main__":main()
