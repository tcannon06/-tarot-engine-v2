"""Fail-closed external receipt gate. No random draws. Public API reads only."""
import base64,hashlib,json,os,re,subprocess,sys,tempfile,urllib.request
from pathlib import Path
REPO="tcannon06/-tarot-engine-v2"
RUNNER="9abfa14814e32d034bd51e65fef9e67a24006935"
def require(ok,msg):
    if not ok: raise ValueError(msg)
def sha(b):return hashlib.sha256(b).hexdigest()
def blob(b):return hashlib.sha1(b"blob "+str(len(b)).encode()+b"\0"+b).hexdigest()
def read(p):return json.loads(Path(p).read_bytes())
def api(path):
    h={"Accept":"application/vnd.github+json","User-Agent":"tarot-private-gate"}
    if os.getenv("GITHUB_TOKEN"):h["Authorization"]="Bearer "+os.environ["GITHUB_TOKEN"]
    with urllib.request.urlopen(urllib.request.Request("https://api.github.com/repos/"+REPO+"/"+path,headers=h),timeout=25) as r:return json.load(r)
def remote(path,fetch=api):
    x=fetch("contents/"+path+"?ref=main")
    b=base64.b64decode(x["content"]);require(blob(b)==x["sha"],"Remote blob mismatch")
    return b
def authorize(reg,registry):
    k=reg.get("authorizationKey");require(isinstance(k,str) and re.fullmatch(r"[0-9a-f]{64}",k),"Missing request authorization")
    entries=registry["requests"];require(k in entries,"Unregistered authorization")
    e=entries[k];require(e["id"]==reg["id"] and e["state"] in ("reserved","captured","archived","completed"),"Authorization mismatch")
    require(len({v["id"] for v in entries.values()})==len(entries),"Duplicate reading ID")
    require(sum(v["state"] in ("reserved","captured","archived") for v in entries.values())<=1,"Multiple outstanding requests")
    return e
def verify(reg,receipt,registry,key,fetch=api):
    authorize(reg,registry);id=reg["id"];require(re.fullmatch(r"D2-[0-9a-f]{32}",id),"External ID required")
    q,r,c=[remote("draw-transport-v2/"+kind+"/"+id+".json",fetch) for kind in ("requests","reservations","captures")]
    request,res,cap=map(json.loads,(q,r,c));m=receipt["metadata"];t=receipt["trace"]
    require(request["id"]==res["id"]==cap["id"]==t["id"]==id,"ID mismatch")
    require(request["mode"]==res["mode"]==cap["mode"]==m["mode"]=="primary" and m["synthetic"] is False,"Primary external receipt required")
    require(request["runnerBlob"]==reg["runnerBlob"]==RUNNER==blob(receipt["pythonCode"].encode()),"Runner mismatch")
    require(reg["publicRequestBlob"]==blob(q) and reg["publicRequestSha256"]==sha(q),"Request mismatch")
    for field,value in {"requestBlob":blob(q),"requestSha256":sha(q),"runnerBlob":RUNNER,"certificateSha256":sha(request["certificate"].encode())}.items():
        require(res[field]==cap[field]==m[field]==value,"Binding mismatch: "+field)
    require(cap["reservationSha256"]==m["reservationSha256"]==sha(r),"Reservation mismatch")
    g=cap["github"];require(g==res["github"]==m["github"] and g["GITHUB_REPOSITORY"]==REPO,"GitHub context mismatch")
    run=fetch("actions/runs/"+str(int(g["GITHUB_RUN_ID"])))
    require(run["conclusion"]=="success" and run["status"]=="completed" and run["event"]=="push" and run["head_sha"]==g["GITHUB_SHA"] and str(run["run_attempt"])==str(g["GITHUB_RUN_ATTEMPT"]) and run["path"].split("@")[0]==".github/workflows/encrypted-python-draw-v2.yml","External workflow not verified")
    cipher=base64.b64decode(cap["ciphertext"],validate=True);require(sha(cipher)==cap["ciphertextSha256"],"Ciphertext mismatch")
    with tempfile.TemporaryDirectory() as tmp:
        cert=Path(tmp)/"cert.pem";cert.write_text(request["certificate"])
        raw=subprocess.run(["openssl","cms","-decrypt","-binary","-inform","DER","-recip",str(cert),"-inkey",str(key)],input=cipher,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
    require(sha(raw)==cap["plaintextSha256"] and json.loads(raw)==receipt,"Original encrypted result differs")
    require(cap["state"]=="encrypted_capture" and not t["failed"] and t["cardCount"]==105,"Failed or incomplete capture")
    return {"id":id,"authorizationKey":reg["authorizationKey"],"requestBlob":blob(q),"reservationBlob":blob(r),"captureBlob":blob(c),"workflowRunId":str(run["id"]),"receiptSha256":sha(raw),"status":"external_verified"}
if __name__=="__main__":
    reg,receipt,registry,key=sys.argv[1:]
    print(json.dumps(verify(read(reg),read(receipt),read(registry),key)))
