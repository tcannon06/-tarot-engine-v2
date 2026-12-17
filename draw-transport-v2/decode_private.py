"""Decrypt opaque GitHub captures only within private context, with integrity validation."""
import argparse,base64,hashlib,json,os,subprocess
from pathlib import Path
from runner import DECK,SPREADS,PROTOCOL,sha,blob,req
def decode(envelope,request,certificate,key):
    req(not (os.environ.get("GITHUB_ACTIONS")=="true" and os.environ.get("GITHUB_REPOSITORY")=="tcannon06/-tarot-engine-v2"),"Never decrypt in the public runner")
    e=json.loads(Path(envelope).read_bytes());r=Path(request).read_bytes();q=json.loads(r)
    req(e["id"]==q["id"] and e["mode"]==q["mode"] and e["requestBlob"]==blob(r) and e["requestSha256"]==sha(r),"Request mismatch")
    req(Path(certificate).read_text()==q["certificate"] and sha(q["certificate"].encode())==e["certificateSha256"],"Recipient mismatch")
    c=base64.b64decode(e["ciphertext"],validate=True);req(sha(c)==e["ciphertextSha256"],"Ciphertext hash mismatch")
    raw=subprocess.run(["openssl","cms","-decrypt","-binary","-inform","DER","-recip",str(certificate),"-inkey",str(key)],input=c,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
    req(sha(raw)==e["plaintextSha256"],"Authenticated plaintext hash mismatch")
    body=json.loads(raw);t=body["trace"];m=body["metadata"]
    req(all(m[k]==e[k] for k in ("id","mode","requestBlob","requestSha256","runnerBlob","certificateSha256","reservationSha256","github")),"Provenance mismatch")
    req(blob(body["pythonCode"].encode())==q["runnerBlob"] and body["deckSource"]==body["pythonCode"] and m["synthetic"]==(q["mode"]=="synthetic"),"Code/mode changed")
    req(t==json.loads(body["executionOutput"]) and t["id"]==q["id"] and t["protocol"]==PROTOCOL,"Trace mismatch")
    if not t["failed"]:
        req(t["cardCount"]==105 and len(t["results"])==11,"Incomplete draw")
        for (s,n),d in zip(SPREADS,t["results"]):
            req(d["spread"]==s and len(d["cards"])==n and len(set(c[0] for c in d["cards"]))==n and all(c[0] in DECK and c[1] in ("U","R") for c in d["cards"]),"Invalid draw")
        req(len(set(d["deckSession"] for d in t["results"]))==11,"Duplicate decks")
    return raw,body
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("envelope");p.add_argument("request");p.add_argument("certificate");p.add_argument("key");p.add_argument("output");a=p.parse_args()
    raw,body=decode(a.envelope,a.request,a.certificate,a.key)
    with Path(a.output).open("xb") as f:f.write(raw)
    os.chmod(a.output,0o600)
    print(json.dumps({"id":body["trace"]["id"],"failed":body["trace"]["failed"],"cards":body["trace"].get("cardCount"),"synthetic":body["metadata"]["synthetic"],"verified":True}))
