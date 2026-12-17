import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import issue_worker as w


def cmd(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, stderr=subprocess.PIPE)


class IsolatedWorkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.root = self.base / "code"
        self.root.mkdir()
        self.remote = self.base / "remote.git"
        cmd("git","init","--bare",str(self.remote))
        cmd("git","init","-b","main",str(self.root))
        cmd("git","-C",str(self.root),"config","user.email","qa@example.invalid")
        cmd("git","-C",str(self.root),"config","user.name","Isolated QA")
        cmd("git","-C",str(self.root),"remote","add","origin",str(self.remote))
        (self.root/w.MARKER).write_bytes(w.MARKER_BYTES)
        cmd("git","-C",str(self.root),"add",w.MARKER)
        cmd("git","-C",str(self.root),"commit","-m","Data-only fixture")
        cmd("git","-C",str(self.root),"push","origin","HEAD:refs/heads/"+w.BRANCH)
        src=Path(__file__).resolve().parents[1]/"draw-transport-v2/runner.py"
        p=self.root/"draw-transport-v2/runner.py"
        p.parent.mkdir()
        shutil.copyfile(src,p)
        self.key=self.base/"recipient.key"
        self.cert=self.base/"recipient.pem"
        cmd("openssl","req","-x509","-newkey","rsa:2048","-nodes","-keyout",str(self.key),
            "-out",str(self.cert),"-subj","/CN=Synthetic QA","-days","1")
        runner=w.load_runner(self.root)
        self.id="D2-"+"a"*32
        q={"id":self.id,"mode":"synthetic","protocol":runner.PROTOCOL,
           "runnerBlob":w.PIN,"certificate":self.cert.read_text()}
        self.event={"action":"opened","repository":{"full_name":w.REPO},"sender":{"login":w.OWNER},
                    "issue":{"number":1,"title":"Tarot draw request "+self.id,"body":json.dumps(q),
                             "user":{"login":w.OWNER},"author_association":"OWNER"}}
        self.recovery=self.base/"recovery"
        self.rng=patch("secrets.SystemRandom",side_effect=AssertionError("Live RNG forbidden in QA"))
        self.rng.start()
        self.addCleanup(self.rng.stop)

    def process(self,event=None):
        return w.process(self.root,event or self.event,self.recovery)

    def test_encrypted_fixture_roundtrip_and_no_redraw(self):
        self.assertEqual(self.process(),"new_capture")
        cap=json.loads((self.recovery/"captures"/(self.id+".json")).read_bytes())
        import base64
        cipher=self.base/"capture.der"
        cipher.write_bytes(base64.b64decode(cap["ciphertext"]))
        raw=cmd("openssl","cms","-decrypt","-binary","-inform","DER","-recip",str(self.cert),
                "-inkey",str(self.key),"-in",str(cipher))
        receipt=json.loads(raw)
        self.assertTrue(receipt["metadata"]["synthetic"])
        self.assertEqual(receipt["trace"]["cardCount"],105)
        self.assertEqual(len(receipt["trace"]["results"]),11)
        self.assertFalse(receipt["trace"]["failed"])
        self.assertEqual(w.blob(receipt["pythonCode"].encode()),w.PIN)
        self.assertEqual(self.process(),"existing_capture")
        after=json.loads((self.recovery/"captures"/(self.id+".json")).read_bytes())
        self.assertEqual(cap,after)
        altered=copy.deepcopy(self.event)
        altered["issue"]["number"]=2
        with self.assertRaisesRegex(ValueError,"Existing ID"):
            self.process(altered)
        self.assertEqual(w.inventory(self.root)["captures"],{self.id})

    def test_untrusted_and_primary_local_rejected(self):
        altered=copy.deepcopy(self.event)
        altered["sender"]["login"]="untrusted"
        with self.assertRaisesRegex(ValueError,"Only owner"):
            self.process(altered)
        altered=copy.deepcopy(self.event)
        q=json.loads(altered["issue"]["body"])
        q["mode"]="primary"
        altered["issue"]["body"]=json.dumps(q)
        with self.assertRaisesRegex(ValueError,"Primary requires"):
            self.process(altered)
        w.refresh(self.root)
        self.assertFalse(w.inventory(self.root)["requests"])

    def test_interrupted_reservation_blocks_any_retry(self):
        original=w.load_runner
        def fail(root):
            runner=original(root)
            def interrupted(path):
                raise RuntimeError("simulated lost worker")
            runner.execute=interrupted
            return runner
        with patch.object(w,"load_runner",side_effect=fail):
            with self.assertRaisesRegex(RuntimeError,"simulated lost"):
                self.process()
        with self.assertRaisesRegex(ValueError,"Outstanding reservation"):
            self.process()
        inv=w.inventory(self.root)
        self.assertEqual(inv["reservations"],{self.id})
        self.assertFalse(inv["captures"])

    def test_owner_activation_and_main_protection_required(self):
        with patch.dict(os.environ,{"PROTECTED_DRAW_V3_PRIMARY_ENABLED":"","GITHUB_SHA":"a"*40}):
            self.assertFalse(w.primary_enabled(lambda:self.fail("Network must not be called when disabled")))
        with patch.dict(os.environ,{"PROTECTED_DRAW_V3_PRIMARY_ENABLED":"true","GITHUB_SHA":"a"*40}):
            self.assertFalse(w.primary_enabled(lambda:{"protected":False,"commit":{"sha":"a"*40}}))
            self.assertFalse(w.primary_enabled(lambda:{"protected":True,"commit":{"sha":"b"*40}}))
            self.assertTrue(w.primary_enabled(lambda:{"protected":True,"commit":{"sha":"a"*40}}))

    def test_foreign_executable_data_ref_rejected(self):
        (self.root/"malicious.py").write_text("this must never be executed")
        cmd("git","-C",str(self.root),"add","malicious.py")
        cmd("git","-C",str(self.root),"commit","-m","Invalid fixture ref")
        cmd("git","-C",str(self.root),"push","origin","HEAD:refs/heads/"+w.BRANCH)
        with self.assertRaisesRegex(ValueError,"Unexpected data-branch"):
            self.process()


if __name__ == "__main__":
    unittest.main()
