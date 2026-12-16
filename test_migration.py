import json, subprocess, tempfile, unittest
from pathlib import Path
from migration import reconcile,git_blob
from engine import db_open
class MigrationTests(unittest.TestCase):
    def test_synthetic_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/"source";root.mkdir()
            def git(*args):return subprocess.check_output(["git","-C",str(root),*args],stderr=subprocess.STDOUT)
            def write(path,obj,lines=False):
                p=root/path;p.parent.mkdir(parents=True,exist_ok=True)
                data=("".join(json.dumps(r)+"\n" for r in obj) if lines else json.dumps(obj)).encode()
                p.write_bytes(data);return {"path":path,"blob":git_blob(data)}
            git("init");git("config","user.email","fixture@example.invalid");git("config","user.name","Synthetic fixture")
            master={**write("m.jsonl",[{"id":"r1"}],True),"rows":1}
            scores={**write("s.json",{"rows":[{"id":"r1","position":1,"eligible":True,"adjusted":True,"score":2}]}),"rows":1}
            checkpoint=write("checkpoint.json",{})
            archive=write("archive.json",{"synthetic":True})
            segment={**write("segment.json",{"batch":"b2","archive":archive,"master":[{"id":"r2"}],"scores":[{"id":"r2","position":1,"eligible":True,"adjusted":True,"score":-1}]}),"batch":"b2","masterRows":1,"scoreRows":1}
            write("data/reading-ledger-v2/manifest.json",{"baseline":{"master":master,"scoring":scores,"checkpoint":checkpoint},"segments":[segment],"counts":{"master":2,"score":2},"through":"synthetic"})
            git("add",".");git("commit","-m","synthetic")
            dry=reconcile(root,"HEAD");self.assertEqual(dry["scoreRows"],2)
            self.assertEqual(dry["historicalAvailable"]["sum"],1)
            db=db_open(Path(tmp)/"private.sqlite")
            try:
                self.assertEqual(reconcile(root,"HEAD",db),dry)
                self.assertEqual(reconcile(root,"HEAD",db),dry)
                self.assertEqual(db.execute("SELECT count(*) FROM legacy_rows").fetchone()[0],4)
            finally:db.close()
if __name__=="__main__":unittest.main()
