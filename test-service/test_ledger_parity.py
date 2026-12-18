"""Byte-parity of service/ledger.py against a real historical append in the private archive.

Private: runs only with TAROT_LOG_ROOT pointing at a local clone of tarot-log that contains the
append commit. Nothing private is read into, written to or printed from the public repo.
For each listed append commit C: check out C^ in a temporary worktree, add C's archive file, run
the ported computation, and require every output file to equal C's committed bytes exactly.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "service"))
import ledger  # noqa: E402

ROOT = os.environ.get("TAROT_LOG_ROOT")
APPENDS = [c for c in os.environ.get("TAROT_LEDGER_PARITY_COMMITS", "72f3862").split(",") if c]


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args])


@unittest.skipUnless(ROOT, "private archive clone not configured")
class LedgerParity(unittest.TestCase):
    def test_historical_appends_byte_identical(self):
        for commit in APPENDS:
            with self.subTest(commit=commit):
                changed = git(ROOT, "show", "--name-only", "--format=", commit).decode().split()
                archive = next(p for p in changed if p.startswith("readings/"))
                with tempfile.TemporaryDirectory() as tmp:
                    wt = str(Path(tmp) / "wt")
                    git(ROOT, "worktree", "add", "--detach", wt, commit + "^")
                    try:
                        raw = git(ROOT, "show", f"{commit}:{archive}")
                        Path(wt, archive).parent.mkdir(parents=True, exist_ok=True)
                        Path(wt, archive).write_bytes(raw)
                        key = json.loads(raw)["registration"]["authorizationKey"]
                        files, result = ledger.compute(wt, archive, raw, key, proof=None)
                        expected = {p for p in changed if p != archive}
                        self.assertEqual(set(files), expected)
                        for path, data in files.items():
                            expected_bytes = git(ROOT, "show", f"{commit}:{path}")
                            if path == "draw-v2/request-authorizations.json":
                                # The service then marks its own entry completed in the same commit.
                                reg = json.loads(expected_bytes)
                                for v in reg["requests"].values():
                                    if v.get("transport") == "service-direct-v5" and v.get("presentation") == "service_returned" and v.get("id") == result["id"]:
                                        v["state"] = "archived"; del v["presentation"]
                                expected_bytes = (json.dumps(reg, indent=2, ensure_ascii=False) + "\n").encode()
                            self.assertEqual(data, expected_bytes, path)
                        self.assertEqual(result["id"], json.loads(raw)["id"])
                    finally:
                        git(ROOT, "worktree", "remove", "--force", wt)


if __name__ == "__main__":
    unittest.main()
