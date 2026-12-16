import json, tempfile, unittest
from pathlib import Path
from engine import *
class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.db=db_open(Path(self.tmp.name)/"test.sqlite")
        q={"position":1,"question":"Synthetic question","target":"Synthetic target","theme":"T","eligible":True,"adjusted":True}
        self.b={"version":"test","matrixVersion":"synthetic","productionApproved":False,"dataset":"fixture","spreads":[{"spread":"S","positions":[q]}],"matrix":{qkey(q):[1,-1]*78}}
        self.h=register(self.db,self.b)
    def tearDown(self):
        self.db.close();self.tmp.cleanup()
    def fixture(self):
        t={"id":"fixture","start":"2026-01-01T12:00:00-08:00","end":"2026-01-01T12:00:01-08:00","protocol":PROTOCOL,"failed":False,"cardCount":1,"results":[{"spread":"S","readingId":"r","deckSession":"d","cards":[["Fool","U"]]}]}
        body={"trace":t,"executionOutput":canonical(t).decode(),"configHash":self.h,"pythonCode":"synthetic fixture, not a draw","verification":"synthetic"}
        raw=canonical(body)
        with self.db:self.db.execute("INSERT INTO captures VALUES(?,?,?,?)",("fixture",self.h,raw,digest(raw)))
        return {"summary":"Synthetic overall","spreads":[{"spread":"S","summary":"Synthetic spread","positions":[{"position":1,"question":"Synthetic question","card":"Fool","orientation":"U","interpretation":"Synthetic meaning","alternatives":"Synthetic alternative"}]}]}
    def test_transaction_and_retry(self):
        s=self.fixture();r=complete(self.db,"fixture",s)
        self.assertEqual(r["cards"],1);self.assertEqual(r["metrics"]["adjusted"]["index"],50)
        self.assertEqual(complete(self.db,"fixture",s),r)
        self.assertEqual(capture(self.db,self.h,"fixture")["trace"]["id"],"fixture")
        s["summary"]="Different"
        with self.assertRaises(ValueError):complete(self.db,"fixture",s)
        self.assertEqual(report(self.db,"fixture",self.h)["equalDay"]["positionWeighted"],50)
        invalidate(self.db,"fixture","Synthetic correction")
        self.assertEqual(report(self.db,"fixture",self.h)["sessions"],[])
        self.assertEqual(verify(self.db,"fixture")["sha256"],r["sha256"])
    def test_failed_completion_keeps_capture(self):
        s=self.fixture();s["spreads"][0]["positions"][0]["orientation"]="R"
        with self.assertRaises(ValueError):complete(self.db,"fixture",s)
        self.assertEqual(self.db.execute("SELECT count(*) FROM completed").fetchone()[0],0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM captures").fetchone()[0],1)
    def test_incomplete_matrix(self):
        self.b["matrix"]={}
        with self.assertRaises(KeyError):register(self.db,self.b)
    def test_missing_scores_not_zero(self):
        self.assertIsNone(metric([{"score":None}])["index"])
    def test_orphan_intent_never_redrawn(self):
        raw=canonical({"synthetic":True})
        with self.db:self.db.execute("INSERT INTO attempts VALUES(?,?,?,?)",("orphan",self.h,raw,digest(raw)))
        self.assertEqual(status(self.db,"orphan")["state"],"interrupted_or_in_progress")
        with self.assertRaises(ValueError):capture(self.db,self.h,"orphan")
    def test_backup_restore(self):
        s=self.fixture();expected=complete(self.db,"fixture",s)
        dest=Path(self.tmp.name)/"backup.sqlite";backup(self.db,dest)
        other=db_open(dest)
        try:self.assertEqual(verify(other,"fixture"),expected)
        finally:other.close()
    def test_immutable(self):
        with self.assertRaises(Exception):self.db.execute("DELETE FROM config")
if __name__=="__main__":unittest.main()
