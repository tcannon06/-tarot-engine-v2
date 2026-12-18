"""Service draw step: run the UNCHANGED pinned RNG (draw-transport-v2/runner.py, blob 9abfa148...)
once for one registered reading ID.

Order of durable effects (each fsync'd before the next step):
  1. <dir>/<id>.reserved   exclusive create. If it already exists, a draw was already attempted
                           for this ID: exit without drawing. Never redraw.
  2. runner.trace(...)     the only randomness. Same function and arguments as the live
                           protected-direct-private-v4 capture.
  3. <dir>/<id>.receipt.json  written atomically (pending file + rename), then printed.

The receipt has the same shape as the v4 direct capture receipt so existing verifiers,
the canonical Node scoring runtime and the private ledger accept it unchanged.
Usage: python3 draw.py --id D2-... --mode primary|synthetic --dir /private/receipts < metadata.json
"""
import argparse
import hashlib
import importlib.util
import json
import os
import re
import sys
from pathlib import Path

PIN = "9abfa14814e32d034bd51e65fef9e67a24006935"
ID = re.compile(r"D2-[0-9a-f]{32}")
TRANSPORT = "service-direct-v5"
ROOT = Path(__file__).resolve().parent.parent


def require(ok, message):
    if not ok:
        raise SystemExit(json.dumps({"error": message}))


def blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def load_runner():
    path = ROOT / "draw-transport-v2" / "runner.py"
    raw = path.read_bytes()
    require(blob(raw) == PIN, "Pinned RNG changed")
    spec = importlib.util.spec_from_file_location("service_pinned_rng", path)
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    return runner, raw.decode()


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_exclusive(path, raw):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
    fsync_dir(path.parent)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--id", required=True)
    p.add_argument("--mode", choices=("primary", "synthetic"), required=True)
    p.add_argument("--dir", required=True)
    a = p.parse_args()
    require(ID.fullmatch(a.id) is not None, "Invalid ID")
    meta = json.loads(sys.stdin.read() or "{}")
    require(isinstance(meta, dict) and set(meta) <= {"registrationBlob", "reservationBlob", "host"}, "Invalid metadata")
    runner, source = load_runner()
    d = Path(a.dir)
    d.mkdir(parents=True, exist_ok=True, mode=0o700)
    receipt_path = d / (a.id + ".receipt.json")
    reserved = d / (a.id + ".reserved")
    try:
        write_exclusive(reserved, encode({"id": a.id, "mode": a.mode, "state": "executing"}))
    except FileExistsError:
        require(False, "Prior draw attempt exists for this ID; recover it, never redraw")
    trace = runner.trace({"id": a.id, "mode": a.mode})
    receipt = encode({
        "trace": trace,
        "executionOutput": runner.compact(trace),
        "pythonCode": source,
        "deckSource": source,
        "metadata": {"id": a.id, "mode": a.mode, "synthetic": a.mode == "synthetic", "transport": TRANSPORT,
                     "runnerBlob": PIN, "pythonVersion": sys.version.split()[0], **meta},
    })
    pending = d / (a.id + ".receipt.json.pending")
    write_exclusive(pending, receipt)
    os.replace(pending, receipt_path)
    fsync_dir(d)
    sys.stdout.buffer.write(receipt)


if __name__ == "__main__":
    main()
