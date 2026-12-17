"""Synthetic only: deterministic fake RNG, no live draws and no private data."""
import json
import unittest
import urllib.error
from unittest.mock import MagicMock, patch
from pathlib import Path
from types import SimpleNamespace
from supplementary_capture import capture, prepare, parse, draw_trace, REGISTRY, CATALOG, ACTIVE, LEGACY_INDEX, TRANSPORT, APPROVAL_BASELINE, blob, sha, encode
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
    def __init__(self,files):self.ref=REF;self.files=files;self.writes=0;self.saved=None;self.baseline=files[CATALOG]
    def head(self):return self.ref
    def read(self,path,ref):
        if ref==APPROVAL_BASELINE and path==CATALOG:return self.baseline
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
        self.legacy=encode({"schema":"supplementary-legacy-deck-index-v1","parents":{}})
        self.files={CATALOG:catalog,LEGACY_INDEX:self.legacy,ACTIVE:encode({"supplementaryCapture":{"status":"enabled_synthetic_verified","pins":self.pins,"legacyDeckIndexBlob":blob(self.legacy)}})};self.rng=FakeRng();self.factory=MagicMock(return_value=self.rng)
        self.refresh()
    def refresh(self):
        raw=encode(self.reg)
        entry={"id":ID,"readingId":self.reg["readingId"],"state":"reserved","transport":TRANSPORT,"pins":self.pins,"registrationBlob":blob(raw)}
        if "parent" in self.reg:entry["parent"]=self.reg["parent"]
        entries={KEY:entry}
        if "parent" in self.reg:entries["primary"]={"id":self.reg["parent"],"state":"completed","transport":"protected-direct-private-v4","archiveBlob":self.reg["parentBlob"]}
        self.files.update({PREFIX+"registration.json":raw,REGISTRY:encode({"requests":entries})})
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
    def new_definition_fixture(self,approved=False):
        self.definition={"spread":"NEW02","positions":self.pos,"cardCount":2,"source":{"fixture":"new"}}
        if approved:
            self.definition["questionApprovalEvidence"]={"kind":"explicit_user_question_approval","spread":"NEW02",
                "positions":self.pos,"proposalMessage":"Synthetic exact questions shown","approvalMessage":"Approved",
                "approvedAt":"2000-01-01T00:00:00+00:00"}
        raw=encode({"spreads":[self.definition]})
        self.reg["catalogBlob"]=blob(raw)
        self.reg["spreads"]=[{"spread":"NEW02","positions":self.pos,"definitionSource":self.definition["source"]}]
        self.files[CATALOG]=raw
        self.refresh()
        self.git.baseline=encode({"spreads":[]})
    def test_new_questions_unapproved_stop_before_reservation(self):
        self.new_definition_fixture()
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called();self.assertEqual(self.git.writes,0)
    def test_new_questions_exactly_approved(self):
        self.new_definition_fixture(approved=True)
        self.assertEqual(self.invoke()["state"],"captured")
        self.factory.assert_called_once()
    def test_edited_questions_require_fresh_approval(self):
        self.new_definition_fixture(approved=True)
        changed=[{"position":1,"question":"Edited fixture?"},{"position":2,"question":"Second fixture?"}]
        self.definition["positions"]=changed
        self.reg["spreads"][0]["positions"]=changed
        raw=encode({"spreads":[self.definition]});self.files[CATALOG]=raw;self.reg["catalogBlob"]=blob(raw)
        self.refresh();self.git.baseline=encode({"spreads":[]})
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called();self.assertEqual(self.git.writes,0)
    def test_pending_approval_even_if_legacy(self):
        self.definition["questionApproval"]="pending_explicit_user_approval"
        raw=encode({"spreads":[self.definition]});self.files[CATALOG]=raw;self.reg["catalogBlob"]=blob(raw)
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
                        legacyDeckIndexBlob=blob(self.legacy),expectedCards=105,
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
    def test_prior_round_excluded_on_every_deck(self):
        original=self.clarifier_fixture()
        first=[]
        for p in original:
            n=len(p["positions"])
            first.append({"spread":p["spread"],"deckSession":p["deckSession"],
                          "cards":[[j,c,"U"] for j,c in enumerate(self.runner.DECK[n:2*n],1)]})
        prior_id="CL105-prior"
        prior_raw=encode({"trace":{"id":prior_id,"parent":"P","cardCount":105,"results":first}})
        path="readings/2000-01-01/prior.json";self.files[path]=prior_raw
        index=encode({"schema":"supplementary-legacy-deck-index-v1","parents":{"P":{"state":"reconciled","archiveBlob":self.reg["parentBlob"],"receipts":[{"path":path,"blob":blob(prior_raw),"readingId":prior_id}]}}})
        self.files[LEGACY_INDEX]=index
        self.files[ACTIVE]=encode({"supplementaryCapture":{"status":"enabled_synthetic_verified","pins":self.pins,"legacyDeckIndexBlob":blob(index)}})
        self.reg["legacyDeckIndexBlob"]=blob(index);self.refresh()
        self.assertEqual(self.invoke()["state"],"captured")
        t=json.loads(self.files[PREFIX+"receipt.json"])["trace"]
        for p,f,row in zip(original,first,t["results"]):
            used={x["card"] for x in p["positions"]}|{c[1] for c in f["cards"]}
            self.assertFalse(used&{c[1] for c in row["cards"]})
    def test_unresolved_prior_is_blocked(self):
        self.clarifier_fixture()
        registry=json.loads(self.files[REGISTRY]);registry["requests"]["prior"]={"id":"D2-"+"e"*32,"state":"completed","parent":"P","transport":TRANSPORT}
        self.files[REGISTRY]=encode(registry)
        with self.assertRaises((KeyError,ValueError)):self.invoke()
        self.factory.assert_not_called()
    def test_inactive_route_is_blocked(self):
        self.files[ACTIVE]=encode({"supplementaryCapture":{"status":"review_only","pins":self.pins}})
        with self.assertRaises(ValueError):self.invoke()
        self.factory.assert_not_called()
if __name__=="__main__":unittest.main()
