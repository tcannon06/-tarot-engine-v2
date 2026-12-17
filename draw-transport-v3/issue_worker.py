"""Candidate: execute pinned V2 RNG from protected code, write only data to a separate ref.
No archive credentials are accepted. Nothing activates this module until the new workflow
is installed on the default branch and the data ref is created.
"""
import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

REPO = "tcannon06/-tarot-engine-v2"
OWNER = "tcannon06"
BRANCH = "draw-data-v3"
REF = "refs/remotes/origin/" + BRANCH
ID = re.compile(r"D2-[0-9a-f]{32}")
DATA = re.compile(r"draw-transport-v2/(requests|reservations|captures|issue-bindings)/(D2-[0-9a-f]{32})\.json")
PIN = "9abfa14814e32d034bd51e65fef9e67a24006935"
MARKER = "draw-transport-v3-data.json"
MARKER_BYTES = b'{"schema":1,"kind":"opaque-draw-data-only"}\n'

def require(ok, message):
    if not ok:
        raise ValueError(message)

def git(root, *args):
    return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null",
                                    "-c", "core.autocrlf=false", "-C", str(root), *args],
                                   stderr=subprocess.PIPE)

def refresh(root):
    git(root, "fetch", "--no-tags", "origin", f"refs/heads/{BRANCH}:{REF}")

def blob(data):
    import hashlib
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()

def event_request(event):
    issue = event.get("issue", {})
    require(event.get("action") == "opened" and event.get("repository", {}).get("full_name") == REPO,
            "Wrong event or repository")
    require(event.get("sender", {}).get("login") == OWNER and issue.get("user", {}).get("login") == OWNER
            and issue.get("author_association") == "OWNER", "Only owner-submitted requests")
    raw = issue.get("body")
    require(isinstance(raw, str) and len(raw.encode()) <= 12000, "Invalid request body")
    def unique(pairs):
        d = {}
        for k,v in pairs:
            require(k not in d, "Duplicate JSON key")
            d[k] = v
        return d
    q = json.loads(raw, object_pairs_hook=unique)
    require(isinstance(q, dict) and set(q) == {"id","mode","protocol","runnerBlob","certificate"},
            "Opaque request fields only")
    require(isinstance(q["id"], str) and ID.fullmatch(q["id"]), "Invalid request ID")
    require(issue.get("title") == "Tarot draw request " + q["id"], "Invalid request title")
    require(type(issue.get("number")) is int and issue["number"] > 0, "Missing issue number")
    require(q["mode"] in ("primary","synthetic") and q["runnerBlob"] == PIN, "Invalid mode or runner pin")
    return q, raw.encode(), issue["number"]

def inventory(root):
    """Reject symlinks, executable blobs, foreign data, or incomplete inventories."""
    items = {k:set() for k in ("requests","reservations","captures","issue-bindings")}
    marker_seen=False
    for line in git(root, "ls-tree", "-r", "-z", REF).split(b"\0"):
        if not line:
            continue
        meta, name = line.split(b"\t", 1)
        mode, kind, oid = meta.split()
        if name.decode()==MARKER:
            require(mode==b"100644" and kind==b"blob" and oid.decode()==blob(MARKER_BYTES),"Invalid data marker")
            marker_seen=True
            continue
        found = DATA.fullmatch(name.decode())
        require(mode == b"100644" and kind == b"blob" and found is not None, "Unexpected data-branch object")
        items[found[1]].add(found[2])
    require(marker_seen,"Missing data-branch marker")
    require(items["requests"] == items["reservations"] == items["issue-bindings"]
            and items["captures"] <= items["reservations"], "Inconsistent data branch inventory")
    return items

def load_runner(root):
    path = root / "draw-transport-v2/runner.py"
    require(blob(path.read_bytes()) == PIN, "Trusted runner changed")
    spec = importlib.util.spec_from_file_location("pinned_draw_runner", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def commit_push(root, paths, message):
    git(root, "add", "--", *[str(p.relative_to(root)) for p in paths])
    git(root, "-c", "user.name=github-actions[bot]", "-c",
        "user.email=41898282+github-actions[bot]@users.noreply.github.com", "commit", "-m", message)
    # No force push: concurrent or stale state must fail closed.
    git(root, "push", "origin", f"HEAD:refs/heads/{BRANCH}")
    refresh(root)
    for p in paths:
        require(git(root, "show", f"{REF}:{p.relative_to(root)}") == p.read_bytes(), "Remote readback mismatch")

def process(root, event, recovery, *, primary_allowed=False):
    root = Path(root).resolve()
    q, raw, issue = event_request(event)
    require(q["mode"] == "synthetic" or primary_allowed, "Primary requires protected GitHub execution")
    runner = load_runner(root)
    refresh(root)
    items = inventory(root)
    id = q["id"]
    require(not (items["requests"] - items["captures"]), "Outstanding reservation; recover first")
    with tempfile.TemporaryDirectory(prefix="tarot-data-") as tmp:
        data = Path(tmp) / "work"
        git(root, "worktree", "add", "--detach", str(data), REF)
        try:
            runner.ROOT = data
            runner.remote = lambda p: git(data, "show", f"{REF}:{p.relative_to(data)}")
            request = runner.loc("requests", id)
            binding = runner.loc("issue-bindings", id)
            reservation = runner.loc("reservations", id)
            capture = runner.loc("captures", id)
            expected = {"id":id,"issueNumber":issue,"requestSha256":runner.sha(raw)}
            if id in items["requests"]:
                require(request.read_bytes() == raw and runner.read(binding) == expected,
                        "Existing ID cannot bind to a different issue or body")
                require(runner.verify(request) == 0, "Existing capture failed; no redraw")
                return "existing_capture"
            request.parent.mkdir(parents=True, exist_ok=True)
            with request.open("xb") as f:
                f.write(raw)
            runner.write(binding, expected)
            runner.reserve(request)
            commit_push(data, [request, binding, reservation], "Reserve opaque issue " + id)
            runner.execute(request)
            commit_push(data, [capture], "Preserve encrypted capture " + id)
            require(runner.verify(request) == 0, "Failed capture preserved; no redraw")
            envelope=runner.read(capture)
            # Public log contains only hashes; the protected archive worker can
            # independently check exact decrypted receipt bytes without a key.
            print(json.dumps({"receiptEvidenceV3":{"id":id,"requestSha256":envelope["requestSha256"],
                "ciphertextSha256":envelope["ciphertextSha256"],"plaintextSha256":envelope["plaintextSha256"],
                "captureBlob":blob(capture.read_bytes()),"state":envelope["state"]}},separators=(",",":")))
            return "new_capture"
        finally:
            # Copy only opaque/encrypted files, even if push or verification failed.
            recovery = Path(recovery)
            for kind in ("requests","issue-bindings","reservations","captures"):
                p = runner.loc(kind, id)
                if p.is_file():
                    dest = recovery / kind / p.name
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(p, dest)
            git(root, "worktree", "remove", "--force", str(data))

def primary_enabled(fetch=None):
    # Repository variable is owner-configurable once, not a per-reading approval.
    if os.environ.get("PROTECTED_DRAW_V3_PRIMARY_ENABLED") != "true":
        return False
    if fetch is None:
        def fetch():
            url="https://api.github.com/repos/"+REPO+"/branches/main"
            req=urllib.request.Request(url,headers={"Accept":"application/vnd.github+json","User-Agent":"tarot-protected-draw"})
            with urllib.request.urlopen(req,timeout=15) as response:
                return json.load(response)
    branch=fetch()
    return branch.get("protected") is True and branch.get("commit",{}).get("sha")==os.environ.get("GITHUB_SHA")

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--event", required=True)
    p.add_argument("--root", default=".")
    p.add_argument("--recovery", required=True)
    a = p.parse_args()
    require(os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("GITHUB_REPOSITORY") == REPO
            and os.environ.get("GITHUB_EVENT_NAME") == "issues"
            and os.environ.get("GITHUB_REF") == "refs/heads/main"
            and bool(os.environ.get("GITHUB_RUN_ID")), "Not the protected GitHub issue workflow")
    event=json.loads(Path(a.event).read_bytes())
    q,_,_=event_request(event)
    allow=primary_enabled() if q["mode"]=="primary" else False
    print(process(a.root, event, a.recovery, primary_allowed=allow))

if __name__ == "__main__":
    main()
