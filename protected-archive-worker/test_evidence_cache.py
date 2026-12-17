import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock
from evidence_cache import identity,verify_cached

class EvidenceCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/"evidence.json"
        self.binding=identity({"id":"fixture"},b"receipt",{"requests":{}},{"run":"1","attempt":"1"})
        self.fetch=Mock(side_effect=lambda p:{"path":p})
        self.logs=Mock(return_value="synthetic evidence")
    def proof(self,fetch,logs):
        for p in ["run","workflow","capture","entry","issue","jobs"]:
            self.assertEqual(fetch(p),{"path":p})
        self.assertEqual(logs(12),"synthetic evidence")
        return {"status":"external_verified","id":"fixture"}
    def execute(self,mode,**kw):
        args=dict(mode=mode,path=self.path,binding=self.binding,verify=self.proof,fetch=self.fetch,fetch_logs=self.logs)
        args.update(kw);return verify_cached(**args)
    def test_two_proof_passes_only_seven_remote_reads(self):
        first=self.execute("record");second=self.execute("replay")
        self.assertEqual(first,second);self.assertEqual(self.fetch.call_count,6);self.assertEqual(self.logs.call_count,1)
        self.assertEqual(self.path.stat().st_mode&0o077,0)
    def test_binding_mismatch_fails_before_network(self):
        self.execute("record")
        with self.assertRaisesRegex(ValueError,"binding"):self.execute("replay",binding="different")
        self.assertEqual(self.fetch.call_count,6)
    def test_missing_response_never_falls_back(self):
        self.execute("record")
        with self.assertRaisesRegex(ValueError,"unknown"):self.execute("replay",verify=lambda f,l:f("new"))
        self.assertEqual(self.fetch.call_count,6)
    def test_replay_requires_all_original_checks(self):
        self.execute("record")
        with self.assertRaisesRegex(ValueError,"differs"):self.execute("replay",verify=lambda f,l:{"status":"external_verified","id":"fixture"})
    def test_failed_proof_never_creates_cache(self):
        with self.assertRaises(ValueError):self.execute("record",verify=lambda f,l:{"status":"failed"})
        self.assertFalse(self.path.exists())
    def test_receipt_and_registry_and_run_bindings(self):
        self.assertNotEqual(self.binding,identity({"id":"fixture"},b"changed",{"requests":{}},{"run":"1","attempt":"1"}))
        self.assertNotEqual(self.binding,identity({"id":"fixture"},b"receipt",{"requests":{"x":1}},{"run":"1","attempt":"1"}))
        self.assertNotEqual(self.binding,identity({"id":"fixture"},b"receipt",{"requests":{}},{"run":"2","attempt":"1"}))
    def test_no_overwrite_or_missing_file_fallback(self):
        with self.assertRaises(ValueError):self.execute("replay")
        self.execute("record")
        with self.assertRaises(ValueError):self.execute("record")
        self.assertEqual(self.fetch.call_count,6)
if __name__=="__main__":unittest.main()
