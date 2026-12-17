"""Synthetic orchestration and atomic-ref tests; no secrets, network or live RNG."""
import json
from pathlib import Path
import tempfile
import unittest
from threading import Barrier, Lock
from unittest.mock import patch,MagicMock
import worker as w

class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.id="D2-"+"a"*32;self.ref="b"*40
        self.q={"id":self.id,"privateCommit":self.ref,"manifestBlob":"c"*40}
    def test_owner_and_opaque_input(self):
        event={"action":"opened","repository":{"full_name":w.PUBLIC},"sender":{"login":"tcannon06"},
               "issue":{"user":{"login":"tcannon06"},"author_association":"OWNER","title":"Tarot processing request "+self.id,"body":json.dumps(self.q)}}
        self.assertEqual(w.event_request(event),self.q)
        event["sender"]["login"]="outsider"
        with self.assertRaises(ValueError):w.event_request(event)
        event["sender"]["login"]="tcannon06";event["issue"]["body"]=json.dumps({**self.q,"question":"Private input"})
        with self.assertRaises(ValueError):w.event_request(event)
    def test_stale_parent_fails_before_write_or_read(self):
        api=MagicMock();api.head.return_value="d"*40
        with self.assertRaisesRegex(ValueError,"not current"):w.process(self.q,api)
        api.read.assert_not_called();api.commit.assert_not_called()
    def test_no_secret_environment_in_child(self):
        with patch.dict("os.environ",{"TAROT_ARCHIVE_TOKEN":"fixture-only","GITHUB_TOKEN":"fixture-public"}):
            with patch.object(w.subprocess,"run",return_value=MagicMock(returncode=0,stdout=b"hidden")) as run:
                self.assertEqual(w.run_silent(["fixture"]),b"hidden")
                self.assertNotIn("TAROT_ARCHIVE_TOKEN",run.call_args.kwargs["env"])
    def test_phase_cache_env_is_explicit_and_no_private_token(self):
        with patch.dict("os.environ",{"TAROT_ARCHIVE_TOKEN":"fixture","TAROT_PROTECTED_EVIDENCE_MODE":"untrusted","TAROT_PROTECTED_EVIDENCE_PATH":"/untrusted"}):
            with patch.object(w.subprocess,"run",return_value=MagicMock(returncode=0,stdout=b"hidden")) as run:
                w.run_silent(["fixture"],evidence_mode="record",evidence_path=Path("/private/fixture"))
                env=run.call_args.kwargs["env"]
                self.assertNotIn("TAROT_ARCHIVE_TOKEN",env)
                self.assertEqual(env["TAROT_PROTECTED_EVIDENCE_MODE"],"record")
                self.assertEqual(env["TAROT_PROTECTED_EVIDENCE_PATH"],"/private/fixture")
                w.run_silent(["fixture"])
                self.assertNotIn("TAROT_PROTECTED_EVIDENCE_MODE",run.call_args.kwargs["env"])
                with self.assertRaises(ValueError):w.run_silent(["fixture"],evidence_mode="record")
    def test_atomic_ref_and_readback(self):
        api=w.Api(w.PRIVATE,"synthetic");data=b'fixture';new="d"*40;tree="e"*40;files={"fixture.json":data}
        head=[self.ref,self.ref,new];calls=[]
        def call(path,method="GET",body=None):
            calls.append((path,method,body))
            if path=="git/ref/heads/main":return {"object":{"sha":head.pop(0)}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":w.blob(data)}
            if path=="git/trees":return {"sha":tree}
            if path=="git/commits":return {"sha":new}
            if path=="git/refs/heads/main":return {}
            raise AssertionError(path)
        with patch.object(api,"call",side_effect=call),patch.object(api,"read",return_value=data):
            self.assertEqual(api.commit(self.ref,files),new)
        ref=[x for x in calls if x[0]=="git/refs/heads/main"]
        self.assertEqual(ref,[("git/refs/heads/main","PATCH",{"sha":new,"force":False})])
    def test_readback_retry_only_never_repeats_patch(self):
        api=w.Api(w.PRIVATE,"synthetic");data=b'fixture';new="d"*40
        responses=[self.ref,self.ref,self.ref,new];calls=[]
        def call(path,method="GET",body=None):
            calls.append((path,method,body))
            if path=="git/ref/heads/main":return {"object":{"sha":responses.pop(0)}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":w.blob(data)}
            if path=="git/trees":return {"sha":"e"*40}
            if path=="git/commits":return {"sha":new}
            if path=="git/refs/heads/main":return {}
            raise AssertionError(path)
        with patch.object(api,"call",side_effect=call),patch.object(api,"read",side_effect=[b'stale',data]),patch.object(w.time,"sleep") as sleep:
            self.assertEqual(api.commit(self.ref,{"fixture.json":data}),new)
            self.assertEqual(sleep.call_count,2)
        self.assertEqual(sum(x[1]=="PATCH" for x in calls),1)
    def test_unrelated_head_never_accepted(self):
        api=w.Api(w.PRIVATE,"synthetic");data=b'fixture';new="d"*40
        heads=[self.ref,self.ref,"9"*40];calls=[]
        def call(path,method="GET",body=None):
            calls.append((path,method,body))
            if path=="git/ref/heads/main":return {"object":{"sha":heads.pop(0)}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":w.blob(data)}
            if path=="git/trees":return {"sha":"e"*40}
            if path=="git/commits":return {"sha":new}
            if path=="git/refs/heads/main":return {}
            raise AssertionError(path)
        with patch.object(api,"call",side_effect=call),patch.object(api,"read") as read,patch.object(w.time,"sleep") as sleep:
            with self.assertRaises(w.CommitConcurrentHeadError):api.commit(self.ref,{"fixture.json":data})
            read.assert_not_called();sleep.assert_not_called()
        self.assertEqual(sum(x[1]=="PATCH" for x in calls),1)
    def test_persistent_file_mismatch_stops_without_write_retry(self):
        api=w.Api(w.PRIVATE,"synthetic");data=b'fixture';new="d"*40
        heads=[self.ref,self.ref,new];calls=[]
        def call(path,method="GET",body=None):
            calls.append((path,method,body))
            if path=="git/ref/heads/main":return {"object":{"sha":heads.pop(0)}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":w.blob(data)}
            if path=="git/trees":return {"sha":"e"*40}
            if path=="git/commits":return {"sha":new}
            if path=="git/refs/heads/main":return {}
            raise AssertionError(path)
        with patch.object(api,"call",side_effect=call),patch.object(api,"read",return_value=b'wrong') as read,patch.object(w.time,"sleep") as sleep:
            with self.assertRaises(w.CommitFileReadbackError):api.commit(self.ref,{"fixture.json":data})
            self.assertEqual(read.call_count,5);self.assertEqual(sleep.call_count,4)
        self.assertEqual(sum(x[1]=="PATCH" for x in calls),1)
    def test_read_many_deduplicates_and_runs_four_independent_reads_together(self):
        api=MagicMock();barrier=Barrier(4,timeout=5);lock=Lock();seen=[]
        def read(path,ref):
            self.assertEqual(ref,self.ref)
            with lock:seen.append(path)
            barrier.wait()
            return path.encode()
        api.read.side_effect=read
        self.assertEqual(w.read_many(api,["a","b","a","c","d"],self.ref),
                         {p:p.encode() for p in "abcd"})
        self.assertEqual(sorted(seen),list("abcd"))
        self.assertEqual(api.read.call_count,4)
    def test_read_many_failure_is_not_silently_ignored(self):
        api=MagicMock()
        def read(path,ref):
            if path=="bad":raise ValueError("fixture failure")
            return b"fixture"
        api.read.side_effect=read
        with self.assertRaisesRegex(ValueError,"fixture failure"):
            w.read_many(api,["ok","bad"],self.ref)
        with self.assertRaisesRegex(ValueError,"Immutable"):
            w.read_many(api,["ok"],"main")
    def test_eight_readbacks_parallel_single_patch_and_identical_blob_reuse(self):
        api=w.Api(w.PRIVATE,"synthetic");new="d"*40;data=b"identical"
        files={f"f{i}.json":data for i in range(8)}
        heads=[self.ref,self.ref,new];calls=[];barrier=Barrier(4,timeout=5)
        def call(path,method="GET",body=None):
            calls.append((path,method,body))
            if path=="git/ref/heads/main":return {"object":{"sha":heads.pop(0)}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":w.blob(data)}
            if path=="git/trees":
                self.assertEqual(len(body["tree"]),8)
                self.assertEqual(len(set(e["sha"] for e in body["tree"])),1)
                return {"sha":"e"*40}
            if path=="git/commits":return {"sha":new}
            if path=="git/refs/heads/main":return {}
            raise AssertionError(path)
        def read(path,ref):
            self.assertEqual(ref,new);barrier.wait();return data
        with patch.object(api,"call",side_effect=call),patch.object(api,"read",side_effect=read) as reads:
            self.assertEqual(api.commit(self.ref,files),new)
            self.assertEqual(reads.call_count,8)
        self.assertEqual(sum(x[0]=="git/blobs" for x in calls),1)
        self.assertEqual(sum(x[1]=="PATCH" for x in calls),1)
    def test_blob_failure_never_publishes(self):
        api=w.Api(w.PRIVATE,"synthetic");calls=[]
        def call(path,method="GET",body=None):
            calls.append((path,method))
            if path=="git/ref/heads/main":return {"object":{"sha":self.ref}}
            if path=="git/commits/"+self.ref:return {"tree":{"sha":"f"*40}}
            if path=="git/blobs":return {"sha":"0"*40}
            raise AssertionError(path)
        with patch.object(api,"call",side_effect=call):
            with self.assertRaisesRegex(ValueError,"Written blob mismatch"):
                api.commit(self.ref,{"f":b"fixture"})
        self.assertFalse(any(m=="PATCH" for _,m in calls))
    def test_processing_only_prepares_eight_private_files(self):
        day="2000-01-01";src=f"execution-inventory/{day}/{self.id}";key="x"
        def b(x):return json.dumps(x).encode()
        receipt=b({"trace":{"id":self.id,"start":day+"T01:00:00-08:00"}})
        reg=b({"authorizationKey":key});sub=b({"fixture":True});manifest=b({"id":self.id,"date":day,"receiptBlob":w.blob(receipt),"registrationBlob":w.blob(reg),"submissionBlob":w.blob(sub)})
        q={**self.q,"manifestBlob":w.blob(manifest)}
        sources={f"draw-v2/processing-requests/{self.id}.json":manifest,f"{src}/decrypted-exact.json":receipt,
                 f"draw-v2/registrations/{self.id}-final.json":reg,f"{src}/submission.json":sub,
                 "draw-v2/request-authorizations.json":b({"requests":{key:{"id":self.id,"state":"captured"}}}),
                 "data/reading-ledger-v2/manifest.json":b({"segments":[]}),"data/analytics-v1/retrieval-index.json":b({}),
                 "reports/latest-cumulative.json":b({"path":"reports/cumulative-fixture.json"}),"reports/cumulative-fixture.json":b({})}
        api=MagicMock();api.head.return_value=self.ref;api.call.return_value={"private":True,"full_name":w.PRIVATE}
        api.read.side_effect=lambda p,r:sources[p];api.commit.return_value="d"*40
        def command(args):
            if args[0]=="node":
                p=Path(args[7]);p.mkdir();(p/"archive.json").write_bytes(b({"id":self.id,"historicalLedgerEligible":True,"externalVerification":{"receiptProvenance":"protected_job_log_v1"}}))
            elif args[0]=="python3":
                p=Path(args[args.index("--out")+1]);p.mkdir()
                for path in ("draw-v2/request-authorizations.json",f"data/reading-ledger-v2/segments/{day}/{self.id}.json",
                             "data/reading-ledger-v2/manifest.json","data/analytics-v1/retrieval-index.json",
                             f"reports/cumulative-{self.id}.json","reports/latest-cumulative.json",f"reports/daily-wave-{day}-through-{self.id}.json"):
                    t=p/path;t.parent.mkdir(parents=True,exist_ok=True);t.write_text("{}")
            return b"private"
        with tempfile.TemporaryDirectory() as d:
            p=Path(d);(p/"private-pins.json").write_text("{}")
            with patch.object(w,"SELF",p),patch.object(w,"run_silent",side_effect=command):
                self.assertEqual(w.process(q,api),"d"*40)
        ref,files=api.commit.call_args.args;self.assertEqual(ref,self.ref);self.assertEqual(len(files),8)
        self.assertIn(f"readings/{day}/{self.id}.json",files)
        self.assertNotIn(f"{src}/decrypted-exact.json",files)
        self.assertEqual(api.read.call_count,len(sources))
        self.assertEqual({c.args[0] for c in api.read.call_args_list},set(sources))
if __name__=="__main__":unittest.main()
