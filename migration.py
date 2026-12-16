"""Read-only legacy Git snapshot importer. Private local checkout only."""
import hashlib, json, subprocess
from pathlib import Path
from engine import canonical, digest, require

def git(root,*args):
    return subprocess.check_output(["git","-C",str(root),*args])
def git_blob(data):
    return hashlib.sha1(b"blob "+str(len(data)).encode()+b"\0"+data).hexdigest()
def snapshot(root,ref):
    commit=git(root,"rev-parse",ref+"^{commit}").decode().strip()
    entries={}
    for line in git(root,"ls-tree","-rz",commit).split(b"\0"):
        if not line: continue
        meta,path=line.split(b"\t",1)
        mode,kind,sha=meta.decode().split()
        require(kind=="blob","Unsupported non-blob entry")
        entries[path.decode()]=sha
    def read(path,expected=None):
        require(path in entries,"Missing source path: "+path)
        data=git(root,"cat-file","blob",entries[path])
        require(git_blob(data)==entries[path] and (expected is None or expected==entries[path]),"Git blob mismatch: "+path)
        return data
    return commit,entries,read

def reconcile(root,ref="HEAD",db=None):
    return reconcile_snapshot(*snapshot(root,ref),db=db)

def reconcile_snapshot(commit,entries,read,db=None):
    manifest=json.loads(read("data/reading-ledger-v2/manifest.json"))
    base=manifest["baseline"]
    master=[json.loads(x) for x in read(base["master"]["path"],base["master"]["blob"]).splitlines() if x.strip()]
    scores=json.loads(read(base["scoring"]["path"],base["scoring"]["blob"]))["rows"]
    require(len(master)==base["master"]["rows"] and len(scores)==base["scoring"]["rows"],"Baseline count mismatch")
    read(base["checkpoint"]["path"],base["checkpoint"]["blob"])
    batches=set()
    for s in manifest["segments"]:
        require(s["batch"] not in batches,"Duplicate segment batch")
        batches.add(s["batch"])
        seg=json.loads(read(s["path"],s["blob"]))
        require(seg["batch"]==s["batch"] and len(seg["master"])==s["masterRows"] and len(seg["scores"])==s["scoreRows"],"Segment identity/count mismatch")
        read(seg["archive"]["path"],seg["archive"]["blob"])
        master.extend(seg["master"]);scores.extend(seg["scores"])
    require(len(master)==manifest["counts"]["master"] and len(scores)==manifest["counts"]["score"],"Manifest total mismatch")
    def duplicates(rows,fields):
        seen=set(); dup=0
        for row in rows:
            key=tuple(row.get(f) for f in fields)
            if key in seen: dup+=1
            seen.add(key)
        return dup
    # Historical parity is descriptive only; do not discard missing or disputed rows.
    eligible=[r for r in scores if r.get("eligible") is True and r.get("adjusted") is True]
    known=[r for r in eligible if type(r.get("score")) is int and -2<=r["score"]<=2]
    total=sum(r["score"] for r in known)
    parity={"rows":len(scores),"eligible":len(eligible),"known":len(known),"missing":len(eligible)-len(known),"sum":total,"availableIndex":50*total/len(known) if known else None}
    # If the historical report exists, compare the published count, sum and index.
    pointer_path="reports/latest-cumulative.json"
    if pointer_path in entries:
        pointer=json.loads(read(pointer_path)); checkpoint=json.loads(read(pointer["path"],pointer["blob"]))
        expected=checkpoint.get("total",{})
        parity["checkpoint"]={"path":pointer["path"],"rows":expected.get("rows"),"n":expected.get("n"),"sum":expected.get("sum"),"index":expected.get("index")}
        import math
        def matches(metric,ref):
            x,y=metric["index"],ref.get("index")
            return metric["n"]==ref.get("n") and metric["sum"]==ref.get("sum") and (x==y or (x is not None and y is not None and math.isclose(x,y,abs_tol=1e-10)))
        def available(rows):
            valid=[r for r in rows if r.get("eligible") is True and r.get("adjusted") is True and type(r.get("score")) is int and -2<=r["score"]<=2]
            n=len(valid);s=sum(r["score"] for r in valid)
            return {"n":n,"sum":s,"index":50*s/n if n else None}
        from collections import defaultdict
        byday=defaultdict(list)
        for row in scores:byday[row.get("date")].append(row)
        discrepancies=[]
        if parity["rows"]!=expected.get("rows") or not matches(available(scores),expected):discrepancies.append("total")
        for theme,ref in expected.get("themes",{}).items():
            if not matches(available([r for r in scores if r.get("theme")==theme]),ref):discrepancies.append("total/theme/"+theme)
        for day,ref in checkpoint.get("daily",{}).items():
            if not matches(available(byday.get(day,[])),ref):discrepancies.append("day/"+day)
            for theme,tref in ref.get("themes",{}).items():
                if not matches(available([r for r in byday.get(day,[]) if r.get("theme")==theme]),tref):discrepancies.append("day/"+day+"/"+theme)
        parity["checkpointMatches"]=not discrepancies
        parity["discrepancies"]=discrepancies
    receipt={"historicalAvailable":parity,"commit":commit,"files":len(entries),"masterRows":len(master),"scoreRows":len(scores),"segments":len(batches),"through":manifest["through"],"duplicateMasterIds":duplicates(master,["id"]),"duplicateScorePositions":duplicates(scores,["id","position"]),"status":"legacy_preserved_not_promoted"}
    if db is not None:
        with db:
            db.execute("BEGIN IMMEDIATE")
            previous=db.execute("SELECT receipt FROM migrations WHERE snapshot=?",(commit,)).fetchone()
            if previous:
                require(json.loads(previous[0])==receipt,"Conflicting migration receipt")
                return receipt
            for path,sha in sorted(entries.items()):
                raw=read(path,sha)
                db.execute("INSERT INTO source_files VALUES(?,?,?,?,?)",(commit,path,sha,digest(raw),raw))
            for kind,rows in (("master",master),("score",scores)):
                for i,row in enumerate(rows):
                    raw=canonical(row)
                    db.execute("INSERT INTO legacy_rows VALUES(?,?,?,?,?)",(commit,kind,i,raw,digest(raw)))
            db.execute("INSERT INTO migrations VALUES(?,?)",(commit,canonical(receipt)))
        require(db.execute("SELECT count(*) FROM source_files WHERE snapshot=?",(commit,)).fetchone()[0]==len(entries),"Source count readback failure")
    return receipt

def compact_bundle(definition,registry,matrix,dataset):
    """Convert private V1 compact lookup without changing scores or deck ordering."""
    from engine import DECK, qkey, validate_bundle
    require(tuple(registry["cards"])==DECK and matrix["orientationOrder"]==["U","R"],"Deck/orientation order mismatch")
    require(matrix["shape"]==[len(matrix["questionIds"]),78,2] and len(matrix["scores"])==len(matrix["questionIds"])*156,"Matrix shape mismatch")
    lookup={}
    for i,qid in enumerate(matrix["questionIds"]):
        question,target=registry["questions"][qid]
        key=qkey({"question":question,"target":target})
        require(key not in lookup,"Duplicate matrix question key")
        lookup[key]=matrix["scores"][i*156:(i+1)*156]
    bundle={"version":definition["id"],"matrixVersion":matrix["matrixVersion"],"productionApproved":matrix["productionApproved"],"dataset":dataset,"standard105":len(definition["spreads"])==11,"spreads":definition["spreads"],"matrix":lookup}
    if any("originalQuestion" in p for s in definition["spreads"] for p in s["positions"]):
        import copy
        bundle["spreads"]=copy.deepcopy(definition["spreads"])
        bundle["mirror"]=True
        bundle["matrix"]={}
        for s in bundle["spreads"]:
            for p in s["positions"]:
                p["adjusted"]=p["eligible"] and (not s["spread"].startswith("HHS09") or p["position"] in (3,6,9))
                if p["eligible"]:
                    bundle["matrix"][qkey(p)]=lookup[qkey({"question":p["originalQuestion"],"target":p["target"]})]
    validate_bundle(bundle)
    return bundle

def attach_benchmark(bundle,benchmark_raw,matrix_source_blob):
    """Import, never replace, a private archived simulation benchmark."""
    benchmark=json.loads(benchmark_raw)
    require(benchmark.get("synthetic") is True and benchmark.get("historicalLedgerEligible") is False,"Only synthetic benchmark accepted")
    require(benchmark["sourceMatrix"]["blob"]==matrix_source_blob,"Benchmark matrix mismatch")
    require(benchmark["columns"][0]=="mean","Benchmark column mismatch")
    require(not bundle.get("mirror") and bundle.get("standard105"),"Benchmark applies to the matching standard definition only")
    counts={}
    for s in bundle["spreads"]:
        for p in s["positions"]:
            if p["adjusted"]:counts[p["theme"]]=counts.get(p["theme"],0)+1
    require(counts==dict(zip(benchmark["themeOrder"],benchmark["themeCounts"])),"Benchmark theme scope mismatch")
    b={**bundle,"benchmark":{"version":"archived-synthetic-benchmark","sourceHash":digest(benchmark_raw),"matrixSourceBlob":matrix_source_blob,"sessions":benchmark["batches"],"seed":benchmark["seed"],"positionWeighted":benchmark["results"]["weighted"][0],"themeBalanced":benchmark["results"]["balanced"][0],"themes":{t:benchmark["results"][t][0] for t in benchmark["themeOrder"]},"method":benchmark["method"]}}
    return b
