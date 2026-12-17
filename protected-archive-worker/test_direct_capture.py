import json
import unittest
from pathlib import Path
from direct_capture import capture,load_runner,encode,blob,sha,TRANSPORT,PIN
from direct_entry import parse

ID="D2-"+"1"*32
KEY=sha(("external-draw:"+ID).encode())
REG="draw-v2/request-authorizations.json"
INTENT=f"draw-v2/registrations/{ID}/registration.json"
class FakePrivate:
    def __init__(self):
        self.ref="0"*40
        pins={k:"a"*40 for k in ("workerBlob","workflowBlob","entryBlob")}
        self.files={REG:encode({"requests":{KEY:{"id":ID,"state":"reserved","transport":TRANSPORT,**pins}}}),
                    INTENT:encode({"id":ID,"authorizationKey":KEY,"transport":TRANSPORT,"runnerBlob":PIN,"drawType":"primary","historicalLedgerEligible":True,"explicitUserRequest":"synthetic fixture",**pins})}
    def head(self):return self.ref
    def read(self,path,ref):
        assert ref==self.ref
        return self.files[path]
    def save_recovery(self,id,parent,path,data):
        assert parent==self.ref
        self.recovery=(id,path,data)
    def commit(self,parent,files):
        assert parent==self.ref
        self.files.update(files);self.ref=sha(encode(sorted(files)))[:40];return self.ref

class DirectTests(unittest.TestCase):
    def setUp(self):
        self.p=FakePrivate()
        self.runner,self.source=load_runner(Path(__file__).resolve().parent.parent)
        self.calls=0
        original=self.runner.trace
        def fixture(q):
            self.calls+=1
            self.assertEqual(json.loads(self.p.files[REG])["requests"][KEY]["state"],"executing")
            return original({**q,"mode":"synthetic"})
        self.runner.trace=fixture
        self.q={"id":ID,"privateCommit":self.p.head(),"registrationBlob":blob(self.p.files[INTENT])}
    def test_capture_and_no_redraw(self):
        result=capture(self.p,self.q,1,self.runner,self.source,{})
        self.assertEqual(result["state"],"captured")
        raw=self.p.files[f"draw-v2/direct-captures/{ID}/receipt.json"]
        self.assertEqual(blob(raw),result["receiptBlob"])
        self.assertEqual(json.loads(raw)["trace"]["cardCount"],105)
        self.assertNotIn("trace",result)
        self.assertEqual(self.p.recovery[2],raw)
        with self.assertRaises(ValueError):
            capture(self.p,{**self.q,"privateCommit":self.p.head()},1,self.runner,self.source,{})
        self.assertEqual(self.calls,1)
    def test_main_commit_failure_preserves_original(self):
        commit=self.p.commit
        def fail_after_reservation(parent,files):
            if any(p.endswith("/receipt.json") for p in files):raise OSError("simulated storage failure")
            return commit(parent,files)
        self.p.commit=fail_after_reservation
        with self.assertRaises(OSError):capture(self.p,self.q,1,self.runner,self.source,{})
        self.assertEqual(self.calls,1)
        self.assertEqual(json.loads(self.p.recovery[2])["trace"]["cardCount"],105)
        with self.assertRaises(ValueError):capture(self.p,{**self.q,"privateCommit":self.p.head()},1,self.runner,self.source,{})
        self.assertEqual(self.calls,1)
    def test_explicit_invalidated_prior_attempt(self):
        old="D2-"+"2"*32
        k=sha(("external-draw:"+old).encode())
        path=f"draw-v2/direct-captures/{old}/invalidation.json"
        failure=encode({"id":old,"receiptAvailable":False})
        self.p.files[f"draw-v2/direct-captures/{old}/failure-observation.json"]=failure
        self.p.files[path]=encode({"id":old,"state":"invalidated_unrecoverable","historicalLedgerEligible":False,"explicitUserRequest":"Exclude failed attempt","failureObservationBlob":blob(failure)})
        reg=json.loads(self.p.files[REG])
        reg["requests"][k]={"id":old,"state":"invalidated_unrecoverable","transport":TRANSPORT,"historicalLedgerEligible":False,"invalidationAuthorized":True,"invalidationPath":path,"failureObservationBlob":blob(failure)}
        self.p.files[REG]=encode(reg)
        self.assertEqual(capture(self.p,self.q,1,self.runner,self.source,{})["state"],"captured")
        self.assertEqual(self.calls,1)
    def test_bad_registration_never_draws(self):
        with self.assertRaises(ValueError):
            capture(self.p,{**self.q,"registrationBlob":"0"*40},1,self.runner,self.source,{})
        self.assertEqual(self.calls,0)
    def test_failed_trace_preserved(self):
        self.runner.trace=lambda q:{"id":ID,"failed":True,"results":[]}
        result=capture(self.p,self.q,1,self.runner,self.source,{})
        self.assertEqual(result["state"],"failed_preserved")
        self.assertIn(f"draw-v2/direct-captures/{ID}/receipt.json",self.p.files)
if __name__=="__main__":unittest.main()
