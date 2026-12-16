"""Run only on an explicit draw request. Input must be a registered intent.
Prints exact execution output and writes a recovery receipt before stdout.
Do not rerun after a failed or interrupted attempt."""
import argparse, json, os, secrets, uuid
from pathlib import Path
from datetime import datetime
from zoneinfo import ZoneInfo
from engine import DECK, PROTOCOL
def now():return datetime.now(ZoneInfo("America/Los_Angeles")).isoformat()
def main():
    p=argparse.ArgumentParser()
    p.add_argument("intent");p.add_argument("receipt");p.add_argument("--clarifier",action="store_true")
    a=p.parse_args()
    i=json.loads(Path(a.intent).read_text());dst=Path(a.receipt)
    # Exclusive reservation before any random operation.
    fd=os.open(dst,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,"w") as f:
        f.write(json.dumps({"id":i["id"],"state":"attempt_reserved"}));f.flush();os.fsync(f.fileno())
    start=now();results=[];t={"id":i["id"],"start":start,"protocol":PROTOCOL}
    try:
        rng=secrets.SystemRandom()
        if a.clarifier:
            t.update({k:i[k] for k in ("parent","spread","position","deckSession")})
            t.update(card=rng.choice(i["remaining"]),orientation="R" if rng.getrandbits(1) else "U")
        else:
            assert i["protocol"]==PROTOCOL
            for s in i["spreads"]:
                cards=rng.sample(DECK,len(s["positions"]))
                results.append({"spread":s["spread"],"readingId":str(uuid.uuid4()),"deckSession":str(uuid.uuid4()),"cards":[[c,"R" if rng.getrandbits(1) else "U"] for c in cards]})
            t.update(results=results,cardCount=sum(len(s["cards"]) for s in results))
        t.update(end=now(),failed=False)
    except BaseException as exc:
        t.update(end=now(),failed=True,error=repr(exc),results=results)
    output=json.dumps(t,ensure_ascii=False,separators=(",",":"))
    # Preserve exact source of the runner and imported deck/protocol source.
    payload={"trace":t,"executionOutput":output,"pythonCode":Path(__file__).read_text(),"deckSource":Path(__file__).with_name("engine.py").read_text()}
    tmp=dst.with_suffix(dst.suffix+".pending")
    fd=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,"w") as f:
        json.dump(payload,f,ensure_ascii=False);f.flush();os.fsync(f.fileno())
    os.replace(tmp,dst)
    print(output)
if __name__=="__main__":main()
