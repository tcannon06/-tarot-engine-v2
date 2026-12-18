"""Service draw step for supplemental readings and full clarifier batches.

Runs the UNCHANGED pinned selection function draw_trace() from
protected-archive-worker/supplementary_capture.py (blob f7e467e3..., the pinned captureBlob of the
live protected supplementary route) with the pinned deck (runner.py, blob 9abfa148...).
The plan (decks, exact questions and remaining cards) is prepared and validated by the service
before reservation, exactly as prepare() did; this step re-checks it against the pinned deck.

Durable order, as in draw.py: exclusive <id>.reserved marker, one draw_trace() call, atomic
<id>.receipt.json, then print. A second attempt for the same ID never draws.
Usage: python3 draw_supplementary.py --id D2-... --mode primary|synthetic --dir DIR < {"registration":..,"plan":..,"meta":..}
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import secrets
import sys
from pathlib import Path

DECK_PIN = "9abfa14814e32d034bd51e65fef9e67a24006935"
CAPTURE_PIN = "f7e467e32bbd88c5ff2ec44786566b0ae601e520"
ID = re.compile(r"D2-[0-9a-f]{32}")
TRANSPORT = "service-supplementary-v5"
ROOT = Path(__file__).resolve().parent.parent


def require(ok, message):
    if not ok:
        raise SystemExit(json.dumps({"error": message}))


def blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def load(path, pin, name):
    raw = path.read_bytes()
    require(blob(raw) == pin, name + " pin changed")
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module, raw.decode()


class SyntheticRandom:
    """Deterministic stand-in for QA only: first n remaining cards, alternating orientation."""
    def __init__(self): self.bit = 0
    def sample(self, population, n): return list(population)[:n]
    def getrandbits(self, k): self.bit ^= 1; return self.bit


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try: os.fsync(fd)
    finally: os.close(fd)


def write_exclusive(path, raw):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(raw); f.flush(); os.fsync(f.fileno())
    fsync_dir(path.parent)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--id", required=True); p.add_argument("--mode", choices=("primary", "synthetic"), required=True); p.add_argument("--dir", required=True)
    a = p.parse_args()
    require(ID.fullmatch(a.id) is not None, "Invalid ID")
    inp = json.loads(sys.stdin.read())
    reg, plan, meta = inp["registration"], inp["plan"], inp.get("meta", {})
    sys.path.insert(0, str(ROOT / "protected-archive-worker"))
    runner, deck_source = load(ROOT / "draw-transport-v2/runner.py", DECK_PIN, "service_pinned_deck")
    capture, source = load(ROOT / "protected-archive-worker/supplementary_capture.py", CAPTURE_PIN, "service_pinned_supplementary")
    deck = list(runner.DECK)
    require(len(set(deck)) == 78 and reg["id"] == a.id and reg["mode"] in ("supplemental", "clarifier"), "Invalid registration")
    require(isinstance(plan, list) and len(plan) == len(reg["spreads"]) and 0 < len(plan) <= 30, "Invalid plan")
    for s, r in zip(plan, reg["spreads"]):
        n = len(s["positions"])
        require(s["spread"] == r["spread"] and s["positions"] == r["positions"], "Plan/registration mismatch")
        require(len(set(s["remaining"])) == len(s["remaining"]) and set(s["remaining"]) <= set(deck) and len(s["remaining"]) >= n, "Invalid remaining deck")
        require([c for c in deck if c in set(s["remaining"])] == s["remaining"], "Remaining cards must keep deck order")
    require(sum(len(s["positions"]) for s in plan) == reg["expectedCards"], "Count changed")
    d = Path(a.dir); d.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        write_exclusive(d / (a.id + ".reserved"), encode({"id": a.id, "mode": a.mode, "state": "executing"}))
    except FileExistsError:
        require(False, "Prior draw attempt exists for this ID; recover it, never redraw")
    trace = capture.draw_trace(reg, plan, secrets.SystemRandom() if a.mode == "primary" else SyntheticRandom())
    receipt = encode({"trace": trace, "executionOutput": json.dumps(trace, separators=(",", ":"), ensure_ascii=False),
                      "pythonCode": source, "deckSource": deck_source,
                      "metadata": {"id": a.id, "mode": reg["mode"], "synthetic": a.mode == "synthetic", "transport": TRANSPORT,
                                   "pins": {"captureBlob": CAPTURE_PIN, "deckBlob": DECK_PIN}, "pythonVersion": sys.version.split()[0], **meta}})
    pending = d / (a.id + ".receipt.json.pending")
    write_exclusive(pending, receipt)
    os.replace(pending, d / (a.id + ".receipt.json")); fsync_dir(d)
    sys.stdout.buffer.write(receipt)


if __name__ == "__main__":
    main()
