"""Tarot Engine V2: local private transactional runtime, Python 3.11+."""
import hashlib
import json
import secrets
import sqlite3
import uuid
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

DECK = tuple("Fool,Magician,High Priestess,Empress,Emperor,Hierophant,Lovers,Chariot,Strength,Hermit,Wheel of Fortune,Justice,Hanged Man,Death,Temperance,Devil,Tower,Star,Moon,Sun,Judgment,World".split(",") + [r+" of "+s for s in ("Wands","Cups","Swords","Pentacles") for r in "Ace Two Three Four Five Six Seven Eight Nine Ten Page Knight Queen King".split()])
PROTOCOL = "RWS78; secrets.SystemRandom; separate fresh deck per spread; without replacement; independent 50/50 orientations"
def canonical(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",",":"), allow_nan=False).encode()
def digest(data):
    return hashlib.sha256(data).hexdigest()
def require(ok, message):
    if not ok:
        raise ValueError(message)
def nonempty(s):
    return isinstance(s,str) and bool(s.strip())
def now():
    return datetime.now(ZoneInfo("America/Los_Angeles")).isoformat()
def timestamp(s):
    t = datetime.fromisoformat(s)
    require(t.utcoffset() is not None, "Offset required")
    return t
def db_open(path):
    path = Path(path).resolve()
    require(not path.is_relative_to(Path(__file__).resolve().parent), "Database must be outside public source checkout")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = sqlite3.connect(path, timeout=30, isolation_level="IMMEDIATE")
    path.chmod(0o600)
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.executescript("""
    CREATE TABLE IF NOT EXISTS config(hash TEXT PRIMARY KEY, body BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY, config_hash TEXT NOT NULL REFERENCES config(hash), body BLOB NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS failures(id TEXT PRIMARY KEY REFERENCES attempts(id), body BLOB NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_index(id TEXT PRIMARY KEY REFERENCES completed(id), dataset TEXT NOT NULL, config_hash TEXT NOT NULL, time TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS session_lookup ON session_index(dataset,config_hash,time);
    CREATE TABLE IF NOT EXISTS captures(id TEXT PRIMARY KEY, config_hash TEXT NOT NULL REFERENCES config(hash), body BLOB NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS completed(id TEXT PRIMARY KEY REFERENCES captures(id), body BLOB NOT NULL, hash TEXT NOT NULL, metrics BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS scores(batch TEXT NOT NULL REFERENCES completed(id), spread TEXT NOT NULL, position INTEGER NOT NULL, question_key TEXT NOT NULL, theme TEXT, eligible INTEGER NOT NULL, adjusted INTEGER NOT NULL, score INTEGER, PRIMARY KEY(batch,spread,position));
    CREATE TABLE IF NOT EXISTS corrections(id TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES captures(id), kind TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS source_files(snapshot TEXT NOT NULL, path TEXT NOT NULL, git_blob TEXT NOT NULL, hash TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(snapshot,path));
    CREATE TABLE IF NOT EXISTS legacy_rows(snapshot TEXT NOT NULL, kind TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(snapshot,kind,ordinal));
    CREATE TABLE IF NOT EXISTS migrations(snapshot TEXT PRIMARY KEY, receipt BLOB NOT NULL);
    """)
    for table in ("config","attempts","failures","session_index","captures","completed","scores","corrections","source_files","legacy_rows","migrations"):
        for action in ("UPDATE","DELETE"):
            db.execute(f"CREATE TRIGGER IF NOT EXISTS immutable_{table}_{action} BEFORE {action} ON {table} BEGIN SELECT RAISE(ABORT,'append only'); END")
    return db

def validate_bundle(bundle):
    require(nonempty(bundle.get("version")) and nonempty(bundle.get("matrixVersion")), "Versioned definition and matrix required")
    require(type(bundle.get("productionApproved")) is bool,"Approval state required")
    require(nonempty(bundle.get("dataset")), "Dataset required")
    spreads=bundle["spreads"]
    require(bool(spreads) and len({s["spread"] for s in spreads})==len(spreads),"Spread IDs must be unique")
    if bundle.get("standard105"):
        require(len(spreads)==11 and sum(len(s["positions"]) for s in spreads)==105 and len(spreads[0]["positions"])==13,"Standard 105 shape")
    for s in spreads:
        positions=s["positions"]
        require(0<len(positions)<=78,"Invalid spread count")
        for i,q in enumerate(positions,1):
            require(q["position"]==i and nonempty(q["question"]) and nonempty(q["target"]),"Invalid position metadata")
            require(type(q["eligible"]) is bool and type(q["adjusted"]) is bool and (not q["adjusted"] or q["eligible"]),"Invalid eligibility")
            if q["eligible"]:
                require(nonempty(q.get("theme")),"Missing theme")
                vals=bundle["matrix"][qkey(q)]
                require(len(vals)==156 and all(type(x) is int and -2<=x<=2 for x in vals),"Incomplete contextual matrix")
    return digest(canonical(bundle))

def qkey(q):
    return json.dumps([q["question"],q["target"]],ensure_ascii=False,separators=(",",":"))
def register(db,bundle):
    h=validate_bundle(bundle)
    with db:
        db.execute("INSERT OR IGNORE INTO config VALUES(?,?)",(h,canonical(bundle)))
    return h
def load_config(db,h):
    r=db.execute("SELECT body FROM config WHERE hash=?",(h,)).fetchone()
    require(r is not None and digest(r[0])==h,"Missing/corrupt configuration")
    return json.loads(r[0])
def capture(db,h,batch_id):
    require(nonempty(batch_id),"Batch ID required")
    existing=db.execute("SELECT config_hash,body,hash FROM captures WHERE id=?",(batch_id,)).fetchone()
    if existing:
        require(existing[0]==h and digest(existing[1])==existing[2],"Conflicting capture")
        return json.loads(existing[1])
    b=load_config(db,h)
    # Commit an intent before randomization. An orphan intent cannot be redrawn
    # automatically: it records an interrupted/unknown execution.
    with db:
        db.execute("BEGIN IMMEDIATE")
        existing=db.execute("SELECT config_hash,body,hash FROM captures WHERE id=?",(batch_id,)).fetchone()
        if existing:
            require(existing[0]==h and digest(existing[1])==existing[2],"Conflicting capture")
            return json.loads(existing[1])
        require(not db.execute("SELECT 1 FROM attempts WHERE id=?",(batch_id,)).fetchone(),"Prior attempt exists without completed capture; preserve and investigate, never redraw same ID")
        intent=canonical({"id":batch_id,"configHash":h,"time":now(),"protocol":PROTOCOL,"questions":[s["positions"] for s in b["spreads"]]})
        db.execute("INSERT INTO attempts VALUES(?,?,?,?)",(batch_id,h,intent,digest(intent)))
    start=now(); results=[]
    code=Path(__file__).read_text()
    try:
        rng=secrets.SystemRandom()
        for s in b["spreads"]:
            cards=rng.sample(DECK,len(s["positions"]))
            results.append({"spread":s["spread"],"readingId":str(uuid.uuid4()),"deckSession":str(uuid.uuid4()),"cards":[[c,"R" if rng.getrandbits(1) else "U"] for c in cards]})
        trace={"id":batch_id,"start":start,"end":now(),"protocol":PROTOCOL,"failed":False,"cardCount":sum(len(s["cards"]) for s in results),"results":results}
        validate_trace(b,trace,batch_id)
        body={"schema":2,"configHash":h,"trace":trace,"executionOutput":canonical(trace).decode(),"pythonCode":code,"verification":"runtime-generated; independent trace audit not asserted"}
        raw=canonical(body)
        with db:
            db.execute("INSERT INTO captures VALUES(?,?,?,?)",(batch_id,h,raw,digest(raw)))
        return body
    except BaseException as error:
        if db.execute("SELECT 1 FROM captures WHERE id=?",(batch_id,)).fetchone(): raise
        failed={"id":batch_id,"start":start,"end":now(),"failed":True,"results":results,"error":repr(error)}
        raw=canonical({"trace":failed,"executionOutput":canonical(failed).decode(),"pythonCode":code})
        with db:
            db.execute("INSERT INTO failures VALUES(?,?,?)",(batch_id,raw,digest(raw)))
        raise

def validate_trace(bundle,trace,batch_id):
    require(trace["id"]==batch_id and trace["protocol"]==PROTOCOL and trace["failed"] is False,"Trace identity/protocol mismatch")
    require(timestamp(trace["end"])>=timestamp(trace["start"]),"Time reversal")
    results=trace["results"]
    require(len(results)==len(bundle["spreads"]),"Spread count mismatch")
    require(len({s["deckSession"] for s in results})==len(results) and len({s["readingId"] for s in results})==len(results),"Duplicate deck/reading identity")
    total=0
    for s,d in zip(results,bundle["spreads"]):
        require(s["spread"]==d["spread"] and nonempty(s["readingId"]) and nonempty(s["deckSession"]),"Spread mismatch")
        cards=s["cards"]
        require(len(cards)==len(d["positions"]) and len({c[0] for c in cards})==len(cards),"Wrong count/duplicate card")
        require(all(len(c)==2 and c[0] in DECK and c[1] in ("U","R") for c in cards),"Invalid card")
        total+=len(cards)
    require(total==trace["cardCount"],"Card count mismatch")
def metric(rows):
    n=len(rows); known=[r["score"] for r in rows if type(r["score"]) is int]
    total=sum(known) if len(known)==n else None
    return {"eligible":n,"known":len(known),"missing":n-len(known),"sum":total,"index":100*total/(2*n) if n and total is not None else None}
def mean(xs):
    return sum(xs)/len(xs) if xs and all(x is not None for x in xs) else None
def metrics(rows,adjusted=True,common_keys=None):
    selected=[r for r in rows if r["eligible"] and (not adjusted or r["adjusted"]) and (common_keys is None or r["questionKey"] in common_keys)]
    groups=defaultdict(list); themes=defaultdict(list)
    for r in selected:
        groups[r["spread"]].append(r); themes[r["theme"]].append(r)
    spreads={k:metric(v) for k,v in groups.items()}; ts={k:metric(v) for k,v in themes.items()}
    return {**metric(selected),"positionWeighted":metric(selected)["index"],"equalSpreadWeighted":mean([x["index"] for x in spreads.values()]),"themeBalanced":mean([x["index"] for x in ts.values()]),"spreads":spreads,"themes":ts}

def complete(db,batch_id,submission):
    """Submission contains full original narrative per position; no second draw or model-based scoring."""
    with db:
        db.execute("BEGIN IMMEDIATE")
        c=db.execute("SELECT config_hash,body,hash FROM captures WHERE id=?",(batch_id,)).fetchone()
        require(c is not None and digest(c[1])==c[2],"Missing or corrupt capture")
        require(not db.execute("SELECT 1 FROM corrections WHERE batch=? AND kind='invalidate'",(batch_id,)).fetchone(),"Invalidated capture")
        capture_body=json.loads(c[1]); b=load_config(db,c[0]); t=capture_body["trace"]
        require(json.loads(capture_body["executionOutput"])==t,"Trace/output mismatch")
        validate_trace(b,t,batch_id)
        require(nonempty(submission.get("summary")),"Overall summary required")
        interpretations=submission["spreads"]
        require(len(interpretations)==len(b["spreads"]),"Missing interpretations")
        rows=[]; records=[]
        for s,d,v in zip(t["results"],b["spreads"],interpretations):
            require(v["spread"]==s["spread"] and nonempty(v.get("summary")) and len(v["positions"])==len(d["positions"]),"Interpretation mismatch")
            positions=[]
            for q,p,(card,ori) in zip(d["positions"],v["positions"],s["cards"]):
                require(p["position"]==q["position"] and p["question"]==q["question"] and p["card"]==card and p["orientation"]==ori,"Interpretation/draw binding mismatch")
                require(nonempty(p.get("interpretation")) and nonempty(p.get("alternatives")),"Full interpretation and alternatives required")
                score=b["matrix"][qkey(q)][2*DECK.index(card)+(ori=="R")] if q["eligible"] else None
                r={"spread":s["spread"],"position":q["position"],"questionKey":qkey(q),"theme":q.get("theme"),"eligible":q["eligible"],"adjusted":q["adjusted"],"score":score}
                rows.append(r);positions.append({**p,"score":score,"target":q["target"],"theme":q.get("theme")})
            records.append({"spread":s["spread"],"readingId":s["readingId"],"deckSession":s["deckSession"],"positions":positions,"summary":v["summary"]})
        m={"full":metrics(rows,False),"adjusted":metrics(rows),"matrixVersion":b["matrixVersion"],"productionApproved":b["productionApproved"]}
        archive={"schema":2,"id":batch_id,"dataset":b["dataset"],"drawType":"primary","captureHash":c[2],"capture":capture_body,"submission":submission,"records":records,"metrics":m}
        raw=canonical(archive); sha=digest(raw)
        existing=db.execute("SELECT hash FROM completed WHERE id=?",(batch_id,)).fetchone()
        if existing:
            require(existing[0]==sha,"Conflicting completion; append correction instead")
        else:
            db.execute("INSERT INTO completed VALUES(?,?,?,?)",(batch_id,raw,sha,canonical(m)))
            db.execute("INSERT INTO session_index VALUES(?,?,?,?)",(batch_id,b["dataset"],c[0],t["start"]))
            db.executemany("INSERT INTO scores VALUES(?,?,?,?,?,?,?,?)",[(batch_id,r["spread"],r["position"],r["questionKey"],r["theme"],r["eligible"],r["adjusted"],r["score"]) for r in rows])
    return verify(db,batch_id)
def verify(db,batch_id):
    r=db.execute("SELECT body,hash,metrics FROM completed WHERE id=?",(batch_id,)).fetchone()
    require(r is not None and digest(r[0])==r[1],"Completion readback failed")
    a=json.loads(r[0]); require(json.loads(r[2])==a["metrics"],"Metric readback failed")
    c=db.execute("SELECT body,hash FROM captures WHERE id=?",(batch_id,)).fetchone()
    require(c and digest(c[0])==c[1]==a["captureHash"] and json.loads(c[0])==a["capture"],"Capture readback failed")
    rows=db.execute("SELECT spread,position,question_key,theme,eligible,adjusted,score FROM scores WHERE batch=?",(batch_id,)).fetchall()
    rr=[dict(zip(("spread","position","questionKey","theme","eligible","adjusted","score"),x)) for x in rows]
    require(len(rr)==a["capture"]["trace"]["cardCount"],"Score count mismatch")
    require(metrics(rr)==a["metrics"]["adjusted"] and metrics(rr,False)==a["metrics"]["full"],"Score projection mismatch")
    return {"id":batch_id,"sha256":r[1],"cards":len(rr),"metrics":a["metrics"],"status":"verified_local_commit"}
def invalidate(db,batch_id,reason):
    require(nonempty(reason),"Correction reason required")
    obj={"id":str(uuid.uuid4()),"batch":batch_id,"kind":"invalidate","reason":reason,"timestamp":now()}
    raw=canonical(obj)
    with db:
        db.execute("INSERT INTO corrections VALUES(?,?,?,?,?)",(obj["id"],batch_id,obj["kind"],raw,digest(raw)))
    return obj
def report(db,dataset,config_hash,view="adjusted"):
    require(view in ("full","adjusted"),"Unknown view")
    result=[]
    for batch,time,metric_blob in db.execute("SELECT s.id,s.time,c.metrics FROM session_index s JOIN completed c ON c.id=s.id WHERE s.config_hash=? AND s.dataset=? AND NOT EXISTS(SELECT 1 FROM corrections WHERE batch=s.id AND kind='invalidate')",(config_hash,dataset)):
        result.append({"id":batch,"time":time,**json.loads(metric_blob)[view]})
    result.sort(key=lambda r:timestamp(r["time"]))
    days=defaultdict(list)
    for r in result: days[r["time"][:10]].append(r)
    fields=("positionWeighted","equalSpreadWeighted","themeBalanced")
    daily=[{"date":d,"sessions":len(rs),**{f:mean([r[f] for r in rs]) for f in fields}} for d,rs in sorted(days.items())]
    return {"dataset":dataset,"configHash":config_hash,"view":view,"sessions":result,"daily":daily,"equalSession":{f:mean([r[f] for r in result]) for f in fields},"equalDay":{f:mean([r[f] for r in daily]) for f in fields}}

def status(db,batch_id):
    for table,state in (("completed","completed"),("captures","captured"),("failures","failed"),("attempts","interrupted_or_in_progress")):
        row=db.execute(f"SELECT hash FROM {table} WHERE id=?",(batch_id,)).fetchone()
        if row:
            invalid=bool(db.execute("SELECT 1 FROM corrections WHERE batch=? AND kind='invalidate'",(batch_id,)).fetchone()) if table in ("completed","captures") else False
            return {"id":batch_id,"state":state,"sha256":row[0],"invalidated":invalid}
    return {"id":batch_id,"state":"unknown"}

def backup(db,path):
    dest=Path(path).resolve()
    require(not dest.is_relative_to(Path(__file__).resolve().parent),"Backup must be outside source checkout")
    require(not dest.exists(),"Backup already exists")
    fd=__import__("os").open(dest,__import__("os").O_CREAT|__import__("os").O_EXCL|__import__("os").O_WRONLY,0o600)
    __import__("os").close(fd)
    target=sqlite3.connect(dest)
    try:
        db.backup(target)
        require(target.execute("PRAGMA integrity_check").fetchone()[0]=="ok","Backup integrity check failed")
    finally: target.close()
    return {"path":str(dest),"sha256":digest(dest.read_bytes()),"bytes":dest.stat().st_size}
