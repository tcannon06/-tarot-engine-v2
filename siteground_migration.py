"""Offline, private SiteGround SQLite snapshot adapter. Never modifies source."""
import argparse, hashlib, json, os, sqlite3
from pathlib import Path
from engine import db_open, digest, require, canonical
from migration import git_blob, reconcile_snapshot

def private_path(path):
    p=Path(path).resolve()
    require(not p.is_relative_to(Path(__file__).resolve().parent),"Private file must be outside public source checkout")
    return p
def stream_hash(p):
    h=hashlib.sha256()
    with open(p,"rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):h.update(block)
    return h.hexdigest()
def read_only(p):
    return sqlite3.connect(p.as_uri()+"?mode=ro",uri=True)
def take_backup(source,dest):
    source,dest=private_path(source),private_path(dest)
    require(source.is_file() and source!=dest and not dest.exists(),"Source must exist; backup must be new")
    fd=os.open(dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600);os.close(fd)
    src=read_only(source);dst=sqlite3.connect(dest)
    try:
        src.execute("PRAGMA query_only=ON")
        src.backup(dst)
        require(dst.execute("PRAGMA integrity_check").fetchone()[0]=="ok","Backup integrity failure")
    finally:dst.close();src.close()
    return {"backup":str(dest),"bytes":dest.stat().st_size,"sha256":stream_hash(dest)}
def inspect_snapshot(path,stage=None):
    p=private_path(path);require(p.is_file(),"Snapshot required")
    require(not Path(str(p)+"-wal").exists(),"Use a standalone backup, not a live database")
    sha=stream_hash(p);source=read_only(p)
    try:
        source.execute("PRAGMA query_only=ON")
        source.execute("BEGIN")
        require(source.execute("PRAGMA integrity_check").fetchone()[0]=="ok","Source integrity failure")
        tables={r[0] for r in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        required={"archive_files","file_versions","current_versions","transactions"}
        require(required<=tables,"Unsupported legacy SQLite format")
        # Verify every immutable source version, not just current files.
        versions=0
        for path,blob,checksum,raw in source.execute("SELECT path,source_blob,sha256,content FROM archive_files UNION ALL SELECT path,blob,sha256,content FROM file_versions"):
            require(git_blob(raw)==blob and digest(raw)==checksum,"Source version hash mismatch: "+path);versions+=1
        require(not source.execute("SELECT 1 FROM current_versions c LEFT JOIN file_versions v ON v.path=c.path AND v.tx_id=c.tx_id WHERE v.path IS NULL LIMIT 1").fetchone(),"Broken version pointer")
        sql="SELECT a.path,a.source_blob,a.sha256 FROM archive_files a WHERE NOT EXISTS(SELECT 1 FROM current_versions c WHERE c.path=a.path) UNION ALL SELECT v.path,v.blob,v.sha256 FROM current_versions c JOIN file_versions v ON v.path=c.path AND v.tx_id=c.tx_id"
        entries={}
        for name,blob,checksum in source.execute(sql):
            require(name not in entries,"Duplicate effective path");entries[name]=blob
        def read(name,expected=None):
            row=source.execute("SELECT v.blob,v.sha256,v.content FROM current_versions c JOIN file_versions v ON v.path=c.path AND v.tx_id=c.tx_id WHERE c.path=?",(name,)).fetchone()
            if row is None:row=source.execute("SELECT source_blob,sha256,content FROM archive_files WHERE path=?",(name,)).fetchone()
            require(row is not None,"Missing source path: "+name)
            blob,checksum,raw=row
            require(git_blob(raw)==blob and digest(raw)==checksum and (expected is None or expected==blob),"Effective source hash mismatch")
            return raw
        receipt=reconcile_snapshot("siteground-sha256:"+sha,entries,read,db=stage)
        receipt["sourceBackupSha256"]=sha
        receipt["sourceVersions"]=versions
        receipt["transactions"]=source.execute("SELECT count(*) FROM transactions").fetchone()[0]
        receipt["sessionStates"]=dict(source.execute("SELECT state,count(*) FROM reading_sessions GROUP BY state")) if "reading_sessions" in tables else {}
        receipt["sourceSnapshotMustBeRetained"]=True
        receipt["status"]="staged_not_promoted" if stage else "dry_run_only"
        source.rollback()
        return receipt
    finally:source.close()
def main():
    p=argparse.ArgumentParser();sub=p.add_subparsers(dest="command",required=True)
    b=sub.add_parser("backup");b.add_argument("source");b.add_argument("destination")
    i=sub.add_parser("inspect");i.add_argument("snapshot");i.add_argument("--stage-db")
    a=p.parse_args()
    if a.command=="backup":out=take_backup(a.source,a.destination)
    else:
        db=db_open(a.stage_db) if a.stage_db else None
        try:out=inspect_snapshot(a.snapshot,db)
        finally:
            if db:db.close()
    print(json.dumps(out,ensure_ascii=False))
if __name__=="__main__":main()
