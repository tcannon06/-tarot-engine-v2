"""Synthetic only: deterministic fake RNG, no live draws and no private data."""
import json
import unittest
import urllib.error
from unittest.mock import MagicMock, patch
from pathlib import Path
from types import SimpleNamespace
from supplementary_capture import capture, prepare, parse, draw_trace, REGISTRY, CATALOG, TRANSPORT, blob, sha, encode
from direct_capture import PIN, load_runner

ROOT=Path(__file__).resolve().parent.parent
ID="D2-"+"a"*32
RID="SUP-test-fixture"
REF="b"*40
KEY=sha(("external-draw:"+ID).encode())
PREFIX=f"draw-v2/supplementary-captures/{ID}/"
class FakeRng:
    def __init__(self):self.samples=0;self.bits=0
    def sample(self,remaining,n):self.samples+=1;return list(remaining[:n])
    def getrandbits(self,n):self.bits+=1;return self.bits%2
class FakeGit:
    def __init__(self,files):self.ref=REF;self.files=files;self.writes=0;self.saved=None
    def head(self):return self.ref
    def read(self,path,ref):
        assert self.ref==ref
        if path not in self.files:raise urllib.error.HTTPError(path,404,"absent",{},None)
        return self.files[path]
    def call(self,path):raise urllib.error.HTTPError(path,404,"absent",{},None)
    def commit(self,parent,files):
        assert parent==self.ref
        self.writes+=1;self.files.update(files);self.ref=sha(encode([self.writes,sorted(files)]))[:40];return self.ref
    def save_recovery(self,id,parent,path,data):self.saved=data
class Tests(unittest.TestCase):
    def setUp(self):
        self.runner,self.deck_source=load_runner(ROOT)
        self.source=(ROOT/"protected-archive-worker/supplementary_capture.py").read_text()
        self.pins={"captureBlob":blob(self.source.encode()),"workflowBlob":"c"*40,"workerBlob":"d"*40,"deckBlob":PIN}
        self.pos=[{"position":1,"question":"Synthetic fixture?"},{"position":2,"question":"Second fixture?"}]
        self.definition={"spread":"TEST02","positions":self.pos,"cardCount":2,"source":{"fixture":True}}
        catalog=encode({"spreads":[self.definition]})
        self.reg={"id":ID,"authorizationKey":KEY,"readingId":RID,"mode":"supplemental","transport":TRANSPORT,
                  "historicalLedgerEligible":False,"explicitUserRequest":"fixture","pins":self.pins,
                  "catalogBlob":blob(catalog),"expectedCards":2,"spreads":[{"spread":"TEST02","positions":self.pos,"definitionSource":self.definition["source"]}]}
        self.files={CATALOG:catalog};self.rng=FakeRng();self.factory=MagicMock(return_value=self.rng)
        self.refresh()
    def refresh(self):
        raw=encode(self.reg)
        entry={"id":ID,"readingId":self.reg["readingId"],"state":"reserved","transport":TRANSPORT,"pins":self.pins,"registrationBlob":blob(raw)}
        if "parent" in self.reg:entry["parent"]=self.reg["parent"]
        self.files.update({PREFIX+"registration.json":raw,REGISTRY:encode({"requests":{KEY:entry}})})
        self.git=FakeGit(self.files);self.q={"id":ID,"privateCommit":REF,"registrationBlob":blob(raw)}
    def invoke(self):
        return capture(self.git,self.q,1,self.runner,self.deck_source,self.source,{},self.pins,self.factory)
    def test_supplemental_capture_one_rng_and_one_receipt(self):
        out=self.invoke();self.assertEqual(out["state"],"captured")
        self.factory.assert_called_once();self.assertEqual(self.rng.samples,1);self.assertEqual(self.rng.bits,2)
        self.assertEqual(self.git.writes,2);self.assertEqual(self.git.saved,self.files[PREFIX+"receipt.json"])
        self.q["privateCommit"]=self.git.head()
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_called_once()
    def test_question_mismatch_stops_before_rng(self):
        self.reg["spreads"][0]["positions"]=[{"position":1,"question":"Changed?"}]
        self.refresh()
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called();self.assertEqual(self.git.writes,0)
    def test_existing_attempt_blocks(self):
        self.files[PREFIX+"reservation.json"]=b"prior"
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called()
    def test_invalid_owner(self):
        with self.assertRaises(ValueError):parse({})
    def test_failed_rng_preserved(self):
        self.rng.getrandbits=MagicMock(side_effect=RuntimeError("fixture"))
        out=self.invoke();self.assertEqual(out["state"],"failed_preserved")
        receipt=json.loads(self.files[PREFIX+"receipt.json"]);self.assertTrue(receipt["trace"]["failed"])
        self.assertEqual(len(receipt["trace"]["partialSelection"]["selectedCards"]),2)
    def clarifier_fixture(self):
        original=[]
        for i,n in enumerate([13,18,6,6,6,9,7,12,10,8,10],1):
            original.append({"spread":f"TEST{i}","deckSession":f"P-D{i}","readingId":f"P-R{i}",
                "positions":[{"position":j+1,"question":f"fixture {i}-{j}","card":c} for j,c in enumerate(self.runner.DECK[:n])]})
        parent={"id":"P","historicalLedgerEligible":True,"externalVerification":{"status":"external_verified"},
                "completed":{"body":{"records":original}}}
        pp="readings/2000-01-01/P.json";self.files[pp]=encode(parent)
        self.reg.update(mode="clarifier",readingId="CL105-fixture",parent="P",parentPath=pp,parentBlob=blob(self.files[pp]),
                        parentHistory={"state":"no_prior_clarifier_found","checkedCommit":REF,"parent":"P"},expectedCards=105,
                        spreads=[{"spread":s["spread"],"deckSession":s["deckSession"],"parentReadingId":s["readingId"],
                                  "positions":[{"position":p["position"],"question":p["question"]} for p in s["positions"]]} for s in original])
        self.refresh()
        return original
    def test_clarifier_excludes_every_original_card(self):
        original=self.clarifier_fixture();out=self.invoke();self.assertEqual(out["state"],"captured")
        t=json.loads(self.files[PREFIX+"receipt.json"])["trace"];self.assertEqual(t["cardCount"],105)
        self.assertEqual(self.rng.samples,11);self.assertEqual(self.rng.bits,105)
        for a,b in zip(original,t["results"]):
            self.assertEqual(a["deckSession"],b["deckSession"])
            self.assertFalse({p["card"] for p in a["positions"]}&{p[1] for p in b["cards"]})
    def test_previous_clarifier_is_blocked(self):
        self.clarifier_fixture()
        registry=json.loads(self.files[REGISTRY]);registry["requests"]["prior"]={"id":"prior","state":"completed","parent":"P"}
        self.files[REGISTRY]=encode(registry)
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called()
    def test_unresolved_history_is_blocked(self):
        self.clarifier_fixture();self.reg["parentHistory"]["state"]="unknown";self.refresh()
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called()
if __name__=="__main__":unittest.main()
