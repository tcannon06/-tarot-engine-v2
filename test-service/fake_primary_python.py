#!/usr/bin/env python3
"""TEST ONLY interpreter shim. Lets the primary-mode pipeline (registry, ledger append) be tested
end to end WITHOUT production randomness: draw.py is run in its deterministic synthetic mode and the
receipt metadata is relabelled primary inside the throwaway test archive. Never used by the service
outside tests; the relabelled receipts exist only in temporary directories."""
import json
import os
import subprocess
import sys
from pathlib import Path

args = sys.argv[1:]
if args and Path(args[0]).name in ("draw.py", "draw_supplementary.py"):
    args = [("synthetic" if a == "primary" else a) for a in args]
    proc = subprocess.run([sys.executable, *args], input=sys.stdin.buffer.read(), capture_output=True)
    if proc.returncode:
        sys.stderr.buffer.write(proc.stderr); sys.exit(proc.returncode)
    d = Path(args[args.index("--dir") + 1]); rid = args[args.index("--id") + 1]
    f = d / (rid + ".receipt.json")
    r = json.loads(f.read_bytes())
    r["metadata"].update(synthetic=False, testRelabelled=True)
    if Path(args[0]).name == "draw.py": r["metadata"]["mode"] = "primary"
    tmp = f.with_suffix(".tmp"); tmp.write_bytes((json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n").encode()); os.replace(tmp, f)
    sys.stdout.buffer.write(f.read_bytes())
else:
    os.execv(sys.executable, [sys.executable, *args])
