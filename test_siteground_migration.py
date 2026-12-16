import json, sqlite3, tempfile, unittest
from pathlib import Path
from engine import db_open,digest
from migration import git_blob
from siteground_migration import take_backup,inspect_snapshot
class SiteGroundMigrationTests(unittest.TestCase):
    def test_readonly_snapshot_with_versions(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);src=p/"live.sqlite";db=sqlite3.connect(src)
            db.executescript("""CREATE TABLE archive_files(path TEXT PRIMARY KEY,mode TEXT,source_blob TEXT,sha256 TEXT,content BLOB);CREATE TABLE transactions(id TEXT PRIMARY KEY,payload_sha256 TEXT,mode TEXT,created_at TEXT);CREATE TABLE file_versions(path TEXT,tx_id TEXT,blob TEXT,sha256 TEXT,content BLOB,PRIMARY KEY(path,tx_id));CREATE TABLE current_versions(path TEXT PRIMARY KEY,tx_id TEXT);CREATE TABLE reading_sessions(id TEXT PRIMARY KEY,date TEXT,state TEXT,registered_at TEXT);""")
            def add(name,obj,lines=False,version=False):
                raw=("".join(json.dumps(r)+"\n" for r in obj) if lines else json.dumps(obj)).encode()
                sha=git_blob(raw)
                if version:
                    db.execute("INSERT INTO file_versions VALUES(?,?,?,?,?)",(name,"tx",sha,digest(raw),raw))
                    db.execute("INSERT INTO current_versions VALUES(?,?)",(name,"tx"))
                else:db.execute("INSERT INTO archive_files VALUES(?,?,?,?,?)",(name,"100644",sha,digest(raw),raw))
                return {"path":name,"blob":sha}
            base={"master":{**add("m.jsonl",[{"id":"r1"}],True),"rows":1},"scoring":{**add("s.json",{"rows":[{"id":"r1","position":1,"eligible":True,"adjusted":True,"score":1}]}),"rows":1},"checkpoint":add("checkpoint.json",{})}
            name="data/reading-ledger-v2/manifest.json"
            add(name,{"baseline":base,"segments":[],"counts":{"master":1,"score":1},"through":"synthetic"})
            db.execute("INSERT INTO transactions VALUES(?,?,?,?)",("tx","synthetic","fixture","synthetic"))
            arc=add("archive.json",{"synthetic":True},version=True)
            seg={**add("segment.json",{"batch":"b","master":[{"id":"r2"}],"scores":[{"id":"r2","position":1,"eligible":True,"adjusted":True,"score":-1}],"archive":arc},version=True),"batch":"b","masterRows":1,"scoreRows":1}
            add(name,{"baseline":base,"segments":[seg],"counts":{"master":2,"score":2},"through":"synthetic"},version=True)
            db.commit();db.close()
            snap=p/"snapshot.sqlite";r=take_backup(src,snap)
            dry=inspect_snapshot(snap);self.assertEqual(dry["scoreRows"],2);self.assertEqual(dry["sourceVersions"],7);self.assertEqual(dry["sourceBackupSha256"],r["sha256"])
            dst=db_open(p/"stage.sqlite")
            try:
                self.assertEqual(inspect_snapshot(snap,dst)["scoreRows"],2)
                self.assertEqual(dst.execute("SELECT count(*) FROM legacy_rows").fetchone()[0],4)
            finally:dst.close()
if __name__=="__main__":unittest.main()
