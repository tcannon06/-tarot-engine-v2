"""Stage presentation acknowledgement, no draw. Commit with expected-head lease.
This is an agent-reported acknowledgement, not proof of chat delivery.
"""
import json,sys
from pathlib import Path
def acknowledge(registry,id,archive_blob):
    matches=[v for v in registry["requests"].values() if v["id"]==id]
    if len(matches)!=1:raise ValueError("Unknown or duplicate ID")
    e=matches[0]
    if e["state"] not in ("archived","completed") or e.get("archiveBlob")!=archive_blob:raise ValueError("Archive binding mismatch")
    e["state"]="completed";e["presentation"]="agent_reported"
if __name__=="__main__":
    source,id,blob,out=sys.argv[1:]
    registry=json.loads(Path(source).read_bytes());acknowledge(registry,id,blob)
    with Path(out).open("x") as f:json.dump(registry,f,indent=2)
