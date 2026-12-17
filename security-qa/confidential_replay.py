"""Synthetic-only CMS round trip; no production credentials or random card draws."""
import json, os, pathlib, subprocess, tempfile
ROOT=pathlib.Path(__file__).resolve().parents[1]
FIXTURE=ROOT/'qa/transport-archives/QA-GIT-TRANSPORT-001.json'
def run(*args, ok=True):
    p=subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if ok and p.returncode: raise RuntimeError('Synthetic command failed: '+str(args[0])+' '+p.stderr.decode()[:500])
    if not ok and not p.returncode: raise RuntimeError('Negative test unexpectedly succeeded')
def cert(d,n):
    key=d/(n+'.key'); crt=d/(n+'.crt')
    run('openssl','req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=synthetic-'+n,'-days','1','-keyout',str(key),'-out',str(crt))
    return key,crt
def enc(src,dst,crt):
    run('openssl','cms','-encrypt','-binary','-aes-256-gcm','-in',str(src),'-outform','DER','-out',str(dst),str(crt))
def dec(src,dst,key,crt,ok=True):
    run('openssl','cms','-decrypt','-binary','-inform','DER','-in',str(src),'-out',str(dst),'-inkey',str(key),'-recip',str(crt),ok=ok)
def main():
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='synthetic-confidential-') as tmp:
        d=pathlib.Path(tmp); wk,wc=cert(d,'worker'); rk,rc=cert(d,'recipient')
        request=d/'request.cms'; enc(FIXTURE,request,wc)
        dec(request,d/'wrong.json',rk,rc,ok=False)
        tampered=bytearray(request.read_bytes());tampered[-1]^=1;(d/'tampered.cms').write_bytes(tampered)
        dec(d/'tampered.cms',d/'tampered.json',wk,wc,ok=False)
        dec(request,d/'input.json',wk,wc)
        assert (d/'input.json').read_bytes()==FIXTURE.read_bytes()
        run('node',str(ROOT/'security-qa/confidential-replay.mjs'),str(d/'input.json'),str(d/'output.json'),str(d/'test.sqlite'))
        enc(d/'output.json',d/'result.cms',rc)
        dec(d/'result.cms',d/'wrong-result.json',wk,wc,ok=False)
        dec(d/'result.cms',d/'result.json',rk,rc)
        expected=json.loads(FIXTURE.read_text()); result=json.loads((d/'result.json').read_text())
        assert result=={k:expected[k] for k in ('receipt','completed','report','presentation')}
        assert result['receipt']['cards']==105
        assert result['receipt']['metrics']['adjusted']['eligible']==83
        assert result['receipt']['metrics']['full']['eligible']==89
    print('Synthetic encrypted replay passed: 105 fixture cards, 89/83 scores, exact archived output, wrong-key and tamper rejection; no live draws.')
if __name__=='__main__': main()
