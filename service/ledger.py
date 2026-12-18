"""Incremental private-ledger append for one verified primary Standard 11 archive.

The computation below is carried over unchanged from tarot-log draw-v2/append_private_ledger.py
(blob fea032e6...): same rows, same aggregation, same index formula, same file layout and byte
serialization. Only the transport-specific proof checks are replaced: instead of the retired
GitHub receipt gates, the archive must carry the service verification block written by the service,
whose capture must match the archived trace byte for byte. Parity is tested against a real
historical append (test-service/test_ledger_parity.py).

No RNG, no rescoring: scores are read from the archive produced by the canonical Node runtime.
Usage: python3 ledger.py --root <tarot-log checkout> --archive readings/<date>/<id>.json --registry-key <key>
Prints JSON {"files": {path: utf8 text}, "summary": {...}}; the caller commits all files atomically.
"""
import argparse
import copy
import hashlib
import json
import pathlib
import sys
from collections import defaultdict
from datetime import datetime
from zoneinfo import ZoneInfo

P = pathlib.Path


def day_of(t): return datetime.fromisoformat(t).astimezone(ZoneInfo("America/Los_Angeles")).date().isoformat()
def read(p): return json.loads(P(p).read_bytes())
def blob(b): return hashlib.sha1(b'blob ' + str(len(b)).encode() + b'\0' + b).hexdigest()
def dump(x): return (json.dumps(x, indent=2, ensure_ascii=False) + '\n').encode()
def add(a, b): return [x + y for x, y in zip(a, b)]


def metric(r):
    e = int(r['eligible']); a = int(r['adjusted']); v = r['score'] if e else 0
    assert not e or (isinstance(v, int) and -2 <= v <= 2)
    return [1, e, e * v, a, a * v]


def aggregate(rs):
    m = [0] * 5; ts = defaultdict(lambda: [0] * 5)
    for r in rs:
        v = metric(r); m = add(m, v); k = r['theme'] or '_'; ts[k] = add(ts[k], v)
    return m, dict(ts)


def idx(n, s): return 50 * s / n if n else None


def summary(m, ts):
    t = {k: {'n': v[3], 'sum': v[4], 'index': idx(v[3], v[4])} for k, v in ts.items() if v[3]}
    return {'rows': m[0], 'n': m[3], 'sum': m[4], 'index': idx(m[3], m[4]), 'themes': t,
            'balanced': sum(v['index'] for v in t.values()) / len(t) if t else None}


def roll(old, new):
    a = {k: copy.deepcopy(v) for k, v in old.items()}
    a['rows'] += new['rows']; a['n'] += new['n']; a['sum'] += new['sum']; a['index'] = idx(a['n'], a['sum'])
    for k, v in new['themes'].items():
        z = a['themes'].setdefault(k, {'n': 0, 'sum': 0, 'index': None}); z['n'] += v['n']; z['sum'] += v['sum']; z['index'] = idx(z['n'], z['sum'])
    a['balanced'] = sum(v['index'] for v in a['themes'].values()) / len(a['themes']); return a


def service_proof(v, root):
    """Replacement for the retired transport gates: the archived capture must equal the receipt that
    was committed to the private archive before interpretation, byte-verified by its Git blob."""
    proof = v.get('serviceVerification') or {}
    c = v['completed']['body']; t = c['capture']['trace']
    assert proof.get('status') == 'service_verified' and proof.get('id') == v['id'], 'Service verification required'
    path = proof.get('receiptPath'); assert path == f"draw-v2/service-captures/{v['id']}/receipt.json", 'Receipt path mismatch'
    raw = (P(root) / path).read_bytes(); assert blob(raw) == proof.get('receiptBlob'), 'Receipt blob mismatch'
    r = json.loads(raw)
    assert r['trace'] == t and r['executionOutput'] == c['capture']['executionOutput'] and r['pythonCode'] == c['capture']['pythonCode'], 'Archive differs from original capture'
    assert r['metadata']['runnerBlob'] == '9abfa14814e32d034bd51e65fef9e67a24006935' == blob(r['pythonCode'].encode()), 'Runner pin mismatch'
    assert r['metadata']['synthetic'] is False and r['metadata']['mode'] == 'primary', 'Synthetic receipt'
    return proof.get('authorizationKey')


def compute(root, archive_path, raw, registry_key, proof=service_proof):
    # Python 3.12 changed float sum() to compensated summation; historical appends used 3.12+.
    assert sys.version_info >= (3, 12), 'Ledger requires Python 3.12+ for float parity with historical appends'
    root = P(root); a_archive = archive_path; a_archive_blob = blob(raw)
    v = json.loads(raw); assert v['historicalLedgerEligible'] is True and v['kind'] == 'primary-tracking'
    c = v['completed']['body']; t = c['capture']['trace']; id = v['id']; assert c['id'] == t['id'] == id and not t['failed'] and not c['testing']
    assert not v.get('encryptedTransport', {}).get('synthetic', False) and not v.get('serviceTransport', {}).get('synthetic', False)
    key = proof(v, root) if proof else registry_key
    assert key == registry_key, 'Authorization key mismatch'
    registry = read(root / 'draw-v2/request-authorizations.json'); entry = registry['requests'].get(key, {}); assert entry.get('id') == id and entry.get('state') in ('reserved', 'captured'), 'Authorization missing or consumed'
    entry['state'] = 'archived'
    entry['archiveBlob'] = a_archive_blob
    assert c['dataset'] == 'primary-tracking'; assert len(c['records']) == 11 and t['cardCount'] == 105
    date = day_of(t['start']); time = t['start']; mp = 'data/reading-ledger-v2/manifest.json'; ip = 'data/analytics-v1/retrieval-index.json'; lp = 'reports/latest-cumulative.json'
    man = read(root / mp); ix = read(root / ip); pointer = read(root / lp); checkpoint = pointer['path']; prev = read(root / checkpoint)
    assert pointer['path'] == checkpoint and pointer['blob'] == blob((root / checkpoint).read_bytes())
    assert ix['source']['manifestBlob'] == blob((root / mp).read_bytes()); assert ix['counts']['canonical'] == man['counts']['score']
    assert id not in ix['sessions'] and not any(s['batch'] == id for s in man['segments']), 'Existing ID: do not append'
    assert datetime.fromisoformat(time) > datetime.fromisoformat(man['through']) and datetime.fromisoformat(time) > datetime.fromisoformat(prev['throughTime']), 'Out-of-order append needs reconciliation'
    master = []; scores = []; spreadstats = {}
    for s, tr in zip(c['records'], t['results']):
        assert s['spread'] == tr['spread'] and s['readingId'] == tr['readingId'] and s['deckSession'] == tr['deckSession']
        sid = s['readingId']; origin = a_archive + '#' + s['spread']
        m = {'id': sid, 'date': date, 'time': time, 'time_precision': 'recorded_execution', 'spread': s['spread'], 'deck': s['deckSession'], 'batch': id, 'draw_type': 'primary', 'review': 'priority_archive_extracted', 'source': a_archive, 'blob': a_archive_blob, 'origin': origin, 'questions': []}
        for q, card in zip(s['positions'], tr['cards']):
            assert [q['card'], q['orientation']] == card
            o = {'U': 'Upright', 'R': 'Reversed'}[q['orientation']]
            m['questions'].append({'position': q['position'], 'question': q['question'], 'answer': q['card'], 'orientation': o})
            scores.append({'origin': origin, 'id': sid, 'batch': id, 'date': date, 'time': time, 'spread': s['spread'], 'position': q['position'], 'question': q['question'], 'card': q['card'], 'orientation': o, 'target': q['target'], 'theme': q['theme'], 'eligible': q['eligible'], 'adjusted': q['adjusted'], 'score': q['score'], 'status': 'profile_contextual_candidate', 'priority': True, 'matrixVersion': c['metrics']['matrixVersion']})
        master.append(m)
    assert len(scores) == 105 and len({(s['spread'], s['position']) for s in scores}) == 105
    seq = lambda x: [(r['spread'], r['position'], r['card'], r['orientation']) for r in x]
    for s in man['segments']:
        try: sd = day_of(s['time'])
        except ValueError: sd = P(s['path']).parent.name
        if sd != date: continue
        f = root / s['path']; assert blob(f.read_bytes()) == s['blob']; assert seq(read(f)['scores']) != seq(scores), 'Duplicate same-day sequence'
    m, ts = aggregate(scores)
    for k, off in [('full', 1), ('adjusted', 3)]:
        x = c['metrics'][k]; assert (m[off], m[off + 1]) == (x['eligible'], x['sum'])
    for k, x in c['metrics']['adjusted']['themes'].items(): assert (ts[k][3], ts[k][4]) == (x['eligible'], x['sum'])
    for s in master:
        ms, tt = aggregate([r for r in scores if r['spread'] == s['spread']]); spreadstats[s['spread']] = {'metric': ms, 'themes': tt}
    seg = {'version': 2, 'batch': id, 'time': time, 'archive': {'path': a_archive, 'blob': a_archive_blob}, 'master': master, 'scores': scores}
    sp = f'data/reading-ledger-v2/segments/{date}/{id}.json'; sb = blob(dump(seg)); entry = {'path': sp, 'blob': sb, 'batch': id, 'time': time, 'masterRows': 11, 'scoreRows': 105}
    man['segments'].append(entry); man['counts']['master'] += 11; man['counts']['score'] += 105; man['through'] = time; mb = blob(dump(man))
    ix['source']['manifestBlob'] = mb; ix['source']['segments'].append([sp, sb, id, 105]); ix['counts']['canonical'] += 105
    ix['sessions'][id] = [date, time, m, ts, spreadstats, 'canonical_ledger']
    day = ix['days'].setdefault(date, {'canonical': [0] * 5, 'overlay': [0] * 5, 'themes': {}, 'overlayThemes': {}})
    day['canonical'] = add(day['canonical'], m)
    for k, x in ts.items(): day['themes'][k] = add(day['themes'].get(k, [0] * 5), x)
    for r in scores:
        k2 = json.dumps([r[k] for k in ('spread', 'position', 'question', 'target', 'theme', 'eligible', 'adjusted')], separators=(',', ':'), ensure_ascii=False)
        q = ix['questions'].setdefault(k2, {'canonical': {}, 'overlay': {}})['canonical']; q[date] = add(q.get(date, [0] * 5), metric(r))
    new = summary(m, ts); prev['added'].append({'id': id, 'path': a_archive, 'blob': a_archive_blob, 'rows': 105}); prev['through'] = prev['throughTime'] = time; prev['priorCheckpoint'] = checkpoint
    prev['latestSession'] = new; prev['daily'].setdefault(date, {'rows': 0, 'n': 0, 'sum': 0, 'index': None, 'themes': {}, 'balanced': None}); prev['daily'][date] = roll(prev['daily'][date], new); prev['total'] = roll(prev['total'], new)
    prev['integratedLedger'].update({'manifestBlob': mb, 'segmentBlob': sb}); prev['test'] = {'deltaOnlyNewBatches': True, 'priorDaysUnchanged': True, 'stagedSegmentVerified': True, 'sameDayDuplicateCheck': True}
    rp = f'reports/cumulative-{id}.json'; rb = blob(dump(prev)); pointer.update({'path': rp, 'blob': rb, 'through': time})
    wave = []; n = s = 0
    for sid, session in sorted(((k, v) for k, v in ix['sessions'].items() if v[0] == date and v[-1] == 'canonical_ledger'), key=lambda z: datetime.fromisoformat(z[1][1])):
        x = session[2]; n += x[3]; s += x[4]; wave.append({'id': sid, 'time': session[1], 'index': idx(x[3], x[4]), 'runningIndex': idx(n, s), 'themes': {k: idx(v[3], v[4]) for k, v in session[3].items() if v[3]}})
    assert sum(w['id'] == id for w in wave) == 1
    assert (n, s) == (prev['daily'][date]['n'], prev['daily'][date]['sum'])
    report = {'date': date, 'scope': 'canonical primary tracking only; synthetic fixtures excluded', 'benchmark': v['report']['benchmark'], 'sessions': len(wave), 'daily': prev['daily'][date], 'wave': wave, 'latest': new, 'sourceManifestBlob': mb}
    files = {'draw-v2/request-authorizations.json': registry, sp: seg, mp: man, ip: ix, rp: prev, lp: pointer, f'reports/daily-wave-{date}-through-{id}.json': report}
    out = {}
    for path, o in files.items():
        out[path] = (json.dumps(o, ensure_ascii=False, separators=(',', ':')) + '\n').encode() if path == ip else dump(o)
    result = {'id': id, 'date': date, 'sessions': len(wave), 'cards': prev['daily'][date]['rows'], 'daily': prev['daily'][date], 'total': prev['total'],
              'latest': new, 'wave': wave, 'benchmark': v['report']['benchmark'], 'manifestBlob': mb, 'segmentBlob': sb}
    return out, result


def main():
    p = argparse.ArgumentParser(); p.add_argument('--root', required=True); p.add_argument('--archive', required=True); p.add_argument('--registry-key', required=True); a = p.parse_args()
    raw = (P(a.root) / a.archive).read_bytes()
    files, result = compute(a.root, a.archive, raw, a.registry_key)
    print(json.dumps({'files': {k: v.decode() for k, v in files.items()}, 'summary': result}, ensure_ascii=False))


if __name__ == '__main__':
    main()
