"""Public GitHub execution of opaque requests; only authenticated encrypted captures leave this process."""
import argparse,base64,hashlib,json,os,re,secrets,subprocess,sys,tempfile
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
DECK=tuple("Fool,Magician,High Priestess,Empress,Emperor,Hierophant,Lovers,Chariot,Strength,Hermit,Wheel of Fortune,Justice,Hanged Man,Death,Temperance,Devil,Tower,Star,Moon,Sun,Judgment,World".split(",")+[r+" of "+s for s in ("Wands","Cups","Swords","Pentacles") for r in "Ace Two Three Four Five Six Seven Eight Nine Ten Page Knight Queen King".split()])
SPREADS=tuple(zip(("RS13-v2","RS18-v1","FS06-v1","RTS06-v1","BU06-v2","HHS09-v1","LOVE07-current-v1","ACS12","ES10-trial-v1","CI08-trial-v1","RT10-trial-v1"),(13,18,6,6,6,9,7,12,10,8,10)))
PROTOCOL="RWS78; secrets.SystemRandom; separate fresh deck per spread; without replacement; independent 50/50 orientations"
ROOT=Path(__file__).resolve().parent.parent
SELF=Path(__file__).resolve()
REPO="tcannon06/-tarot-engine-v2"
def req(ok,msg):
    if not ok:raise ValueError(msg)
def now():return datetime.now(ZoneInfo("America/Los_Angeles")).isoformat()
def sha(b):return hashlib.sha256(b).hexdigest()
def blob(b):return hashlib.sha1(b"blob "+str(len(b)).encode()+b"\0"+b).hexdigest()
def compact(o):return json.dumps(o,separators=(",",":"),ensure_ascii=False)
def read(p):return json.loads(p.read_bytes())
def write(p,o):
    p.parent.mkdir(parents=True,exist_ok=True)
    with p.open("x",encoding="utf8") as f:f.write(json.dumps(o,indent=2)+"\n");f.flush();os.fsync(f.fileno())
def ctx():return {k:os.environ.get(k) for k in ("GITHUB_REPOSITORY","GITHUB_RUN_ID","GITHUB_RUN_ATTEMPT","GITHUB_SHA","GITHUB_WORKFLOW_REF")}
def loc(kind,id):return ROOT/"draw-transport-v2"/kind/(id+".json")
def check(p):
    p=Path(p).resolve();q=read(p);id=q["id"]
    req(set(q)=={"id","mode","protocol","runnerBlob","certificate"},"Opaque request fields only")
    req(re.fullmatch(r"D2-[0-9a-f]{32}",id) is not None and p==loc("requests",id),"Opaque ID required")
    req(q["mode"] in ("synthetic","primary") and q["protocol"]==PROTOCOL,"Invalid mode/protocol")
    req(q["runnerBlob"]==blob(SELF.read_bytes()),"Runner pin mismatch")
    cert=q["certificate"]
    req(re.fullmatch(r"-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?",cert) is not None and len(cert)<7000,"X509 public certificate only")
    return q,p
def binding(q,p):return {"id":q["id"],"mode":q["mode"],"requestBlob":blob(p.read_bytes()),"requestSha256":sha(p.read_bytes()),"runnerBlob":q["runnerBlob"],"certificateSha256":sha(q["certificate"].encode())}
def remote(p):return subprocess.check_output(["git","show","refs/remotes/origin/main:"+str(p.relative_to(ROOT))],cwd=ROOT)
def reserve(p):
    q,p=check(p);r=loc("reservations",q["id"]);c=loc("captures",q["id"])
    req(not r.exists() and not c.exists(),"Already reserved; never redraw")
    write(r,{**binding(q,p),"state":"reserved","time":now(),"github":ctx()})
    return r
def trace(q):
    t={"id":q["id"],"protocol":PROTOCOL,"start":now()};results=[];partial=None
    try:
        rng=secrets.SystemRandom() if q["mode"]=="primary" else None
        for i,(s,n) in enumerate(SPREADS,1):
            cards=rng.sample(DECK,n) if rng is not None else list(DECK[i-1:i-1+n])
            partial={"spread":s,"selectedCards":cards,"orientationsAssigned":[]}
            row={"spread":s,"readingId":f'{q["id"]}-{s}',"deckSession":f'{q["id"]}-D{i}',"cards":[]}
            for j,c in enumerate(cards):
                o=("R" if rng.getrandbits(1) else "U") if rng is not None else ("R" if (i+j)%2 else "U")
                row["cards"].append([c,o]);partial["orientationsAssigned"].append(o)
            results.append(row);partial=None
        t.update(results=results,cardCount=sum(len(r["cards"]) for r in results),failed=False,end=now())
    except BaseException as e:t.update(results=results,partialSelection=partial,failed=True,end=now(),error=repr(e))
    return t
def execute(p):
    q,p=check(p);r=loc("reservations",q["id"]);c=loc("captures",q["id"]);b=binding(q,p);res=read(r)
    req(not c.exists() and all(res.get(k)==v for k,v in b.items()),"Reservation invalid or capture already exists")
    req(remote(r)==r.read_bytes() and res["github"]==ctx(),"Prior attempt or missing durable reservation; no draw")
    if q["mode"]=="primary":req(os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")==REPO and bool(os.environ.get("GITHUB_RUN_ID")),"Real draw allowed on GitHub only")
    # Verify the encryption recipient and capability BEFORE the irreversible draw.
    with tempfile.TemporaryDirectory() as tmp:
        cert=Path(tmp)/"cert.pem";cert.write_text(q["certificate"])
        def encrypt(raw):
            return subprocess.run(["openssl","cms","-encrypt","-binary","-aes-256-gcm","-outform","DER",str(cert)],input=raw,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
        encrypt(b"crypto-preflight-no-draw")
        with r.with_suffix(".executing").open("x") as f:f.write(res["time"]);f.flush();os.fsync(f.fileno())
        t=trace(q);out=compact(t)
        body={"trace":t,"executionOutput":out,"pythonCode":SELF.read_text(),"deckSource":SELF.read_text(),"metadata":{**b,"synthetic":q["mode"]=="synthetic","reservationSha256":sha(r.read_bytes()),"github":ctx(),"pythonVersion":sys.version}}
        raw=compact(body).encode();cipher=encrypt(raw)
        envelope={**b,"github":ctx(),"reservationSha256":sha(r.read_bytes()),"state":"failed_preserved" if t["failed"] else "encrypted_capture","cipher":"CMS AES-256-GCM + RSA recipient","plaintextSha256":sha(raw),"ciphertextSha256":sha(cipher),"ciphertext":base64.b64encode(cipher).decode()}
        write(c,envelope);print(compact({"id":q["id"],"state":envelope["state"],"ciphertextSha256":envelope["ciphertextSha256"]}))
    return c
def verify(p):
    q,p=check(p);r=loc("reservations",q["id"]);c=loc("captures",q["id"]);e=read(c);res=read(r)
    req(all(e.get(k)==v for k,v in binding(q,p).items()) and e["reservationSha256"]==sha(r.read_bytes()) and e["github"]==res["github"],"Receipt binding mismatch")
    req(sha(base64.b64decode(e["ciphertext"],validate=True))==e["ciphertextSha256"],"Ciphertext checksum mismatch")
    print(compact({"id":q["id"],"state":e["state"],"ciphertextSha256":e["ciphertextSha256"]}))
    return 0 if e["state"]=="encrypted_capture" else 2
def main():
    p=argparse.ArgumentParser();p.add_argument("command",choices=("reserve","execute","verify"));p.add_argument("request");a=p.parse_args()
    if a.command=="reserve":reserve(a.request)
    elif a.command=="execute":execute(a.request)
    else:return verify(a.request)
    return 0
if __name__=="__main__":sys.exit(main())
