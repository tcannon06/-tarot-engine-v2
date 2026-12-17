import json
import unittest
import urllib.error
from unittest.mock import MagicMock,patch
from pathlib import Path
from pre_rng_recovery import verify_failure,recover,parse,absent,ORIGINAL_CAPTURE_BLOB,ORIGINAL_WORKFLOW,PUBLIC
from direct_capture import encode,blob,sha,PIN,TRANSPORT,load_runner

ID="D2-"+"a"*32
KEY=sha(("external-draw:"+ID).encode())
PREFIX=f"draw-v2/direct-captures/{ID}/"
REG="draw-v2/request-authorizations.json"
INTENT=f"draw-v2/registrations/{ID}/registration.json"
class Fixture:
    def __init__(self):
        self.ref="a"*40;self.pins={k:"b"*40 for k in ("workflowBlob","recoveryBlob","workerBlob")}
        self.reg={"id":ID,"authorizationKey":KEY,"transport":TRANSPORT,"runnerBlob":PIN,"drawType":"primary","historicalLedgerEligible":True,"explicitUserRequest":"fixture"}
        oldpins={"workflowBlob":"c"*40,"entryBlob":"d"*40,"workerBlob":ORIGINAL_CAPTURE_BLOB}
        self.reg.update(oldpins);raw=encode(self.reg)
        self.old={"id":ID,"state":"executing","issueNumber":1,"registrationBlob":blob(raw),"github":{"GITHUB_RUN_ID":"1","GITHUB_RUN_ATTEMPT":"1","GITHUB_SHA":"e"*40}}
        old=encode(self.old)
        fail=encode({"id":ID,"reservationBlob":blob(old)})
        self.auth={"id":ID,"explicitUserRequest":"fixture","policy":"one execution only after proven pre-RNG failure","registrationBlob":blob(raw),"originalReservationBlob":blob(old),"failureObservationBlob":blob(fail),"pins":self.pins}
        au=encode(self.auth)
        self.entry={"id":ID,"state":"recovery_reserved","transport":TRANSPORT,"issueNumber":1,"reservationBlob":blob(old),"originalReservationBlob":blob(old),"originalRegistrationBlob":blob(raw),"recoveryAuthorizationBlob":blob(au),"recoveryPins":self.pins}
        self.files={REG:encode({"requests":{KEY:self.entry}}),INTENT:raw,PREFIX+"reservation.json":old,PREFIX+"failure-observation.json":fail,PREFIX+"recovery-authorization.json":au}
        self.q={"id":ID,"privateCommit":self.ref,"authorizationBlob":blob(au)}
        self.writes=0
    def head(self):return self.ref
    def read(self,p,ref):
        assert ref==self.ref
        if p not in self.files:raise urllib.error.HTTPError(p,404,"missing",{},None)
        return self.files[p]
    def call(self,p):raise urllib.error.HTTPError(p,404,"missing",{},None)
    def commit(self,parent,files):
        assert parent==self.ref
        self.writes+=1;self.files.update(files);self.ref=sha(encode(sorted(files)))[:40];return self.ref
    def save_recovery(self,id,parent,path,data):
        self.saved=data
class Tests(unittest.TestCase):
    def setUp(self):
        self.p=Fixture();self.runner,self.source=load_runner(Path(__file__).resolve().parent.parent)
        self.runner.trace=MagicMock(return_value={"id":ID,"failed":False,"results":[]})
    def invoke(self):
        return recover(self.p,None,self.p.q,2,self.runner,self.source,{},self.p.pins,None)
    def test_exactly_one_recovery_and_original_unchanged(self):
        original=self.p.files[PREFIX+"reservation.json"]
        with patch("pre_rng_recovery.verify_failure",return_value=True):
            out=self.invoke();self.assertEqual(out["state"],"captured");self.assertEqual(self.p.files[PREFIX+"reservation.json"],original)
            self.assertEqual(self.p.writes,2);self.runner.trace.assert_called_once()
            self.p.q["privateCommit"]=self.p.head()
            with self.assertRaises(ValueError):self.invoke()
            self.runner.trace.assert_called_once()
    def test_existing_receipt_blocks(self):
        self.p.files[PREFIX+"receipt.json"]=b'existing'
        with self.assertRaises(ValueError):self.invoke()
        self.runner.trace.assert_not_called();self.assertEqual(self.p.writes,0)
    def test_failed_proof_blocks(self):
        with patch("pre_rng_recovery.verify_failure",side_effect=ValueError("not proven")):
            with self.assertRaises(ValueError):self.invoke()
        self.runner.trace.assert_not_called();self.assertEqual(self.p.writes,0)
    def test_prior_rng_log_rejected(self):
        p=MagicMock();reg=self.p.reg;old=self.p.old;old["github"]["GITHUB_SHA"]="e"*40
        fail={"id":ID,"state":"failed_before_rng_observed","workerBlob":ORIGINAL_CAPTURE_BLOB,"rngPhaseObserved":False,"publicIssue":1,"registrationBlob":old["registrationBlob"],"publicRun":1,"publicJob":2,"publicCommit":"e"*40,"registrationCommit":"f"*40}
        run={"id":1,"status":"completed","conclusion":"failure","event":"issues","head_branch":"main","actor":{"login":"tcannon06"},"head_sha":"e"*40,"run_attempt":1,"path":ORIGINAL_WORKFLOW}
        issue={"title":"Tarot direct request "+ID,"user":{"login":"tcannon06"},"author_association":"OWNER","body":json.dumps({"id":ID,"registrationBlob":old["registrationBlob"],"privateCommit":"f"*40})}
        p.call.side_effect=[run,issue,{"jobs":[{"name":"capture","id":2,"conclusion":"failure"}]}]
        with patch("pre_rng_recovery.blob",side_effect=[reg["workflowBlob"],reg["workerBlob"],reg["entryBlob"]]):
            with self.assertRaises(ValueError):
                verify_failure(p,reg,old,fail,lambda job:'Capture phase: reservation_write\nCapture phase: rng\n{"captureFailure":{"phase":"reservation_write"}}')
    def test_wrong_owner(self):
        with self.assertRaises(ValueError):parse({"action":"opened"})
if __name__=="__main__":unittest.main()
