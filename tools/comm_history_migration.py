#!/usr/bin/env python3
"""Historical communication-timing recovery (read-only on sources; deterministic, idempotent output).

Finds every date-targeted communication reading in the private archive by its questions,
extracts each position exactly as recorded (cards, orientations, original scores or labels,
interpretations, draw time, target date) with provenance, deduplicates copies of the same
reading across sources, and writes:
  data/communication-history-v1/records.jsonl   one line per position
  data/communication-history-v1/audit.json      every reading, its sources, counts, discrepancies
Nothing is redrawn, reinterpreted or rescored. Missing scores are null. Re-running on the same
archive produces identical bytes; already-migrated readings are never duplicated.
Usage: comm_history_migration.py <tarot-log checkout> [--write]
"""
import hashlib, json, os, re, subprocess, sys, datetime as dt

ROOT = sys.argv[1]
OUT = 'data/communication-history-v1'
DECK = json.load(open(os.path.join(os.path.dirname(__file__), 'deck.json')))
MONTHS = {m: i for i, m in enumerate(['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'], 1)}
REC = re.compile(r'receptiv|receiving (additional )?communication|hearing from me|receiv\w* my apology|perceive my apology', re.I)
INI = re.compile(r'independently|initiat|reestablish|re-establish|reach out to me|contact me', re.I)

def blob(path):
    return subprocess.check_output(['git', '-C', ROOT, 'hash-object', './' + path]).decode().strip()

# ---- card names -------------------------------------------------------------------------
ALIASES = {}
for c in DECK:
    ALIASES[c.lower()] = c; ALIASES['the ' + c.lower()] = c
    if ' of ' in c: ALIASES[c.lower().replace(' of ', ' ')] = c          # "Eight Swords", "Wheel Fortune"
ALIASES['judgement'] = 'Judgment'; ALIASES['wheel fortune'] = 'Wheel of Fortune'
CARD_RE = re.compile(r'\b(' + '|'.join(sorted((re.escape(k) for k in ALIASES), key=len, reverse=True)) + r')\b', re.I)
ORIENT = {'u': 'U', 'upright': 'U', 'r': 'R', 'reversed': 'R', 'rev': 'R'}
CARD_OR = re.compile(CARD_RE.pattern + r'\s*(?:[-—,]\s*)?(\(?(?:upright|reversed|U|R)\b\)?)?', re.I)

def card_in(text):
    """First card + orientation in text: (card, 'U'|'R'|None, end index)."""
    m = CARD_OR.search(text)
    if not m: return None
    o = (m.group(2) or '').strip('()').lower()
    return ALIASES[m.group(1).lower()], ORIENT.get(o), m.end()

# ---- dates ------------------------------------------------------------------------------
def parse_date(s, year=2026, ref_month=None):
    s = s.strip()
    m = re.match(r'^(\d{4})-(\d{2})-(\d{2})', s)
    if m: return m.group(0)
    m = re.match(r'^(?:mon|tue|wed|thu|fri|sat|sun)\w*,?\s+', s, re.I)
    if m: s = s[m.end():]
    m = re.match(r'^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:,\s*(\d{4}))?\b', s)
    if m and m.group(1)[:3].lower() in MONTHS:
        mon = MONTHS[m.group(1)[:3].lower()]; y = int(m.group(3) or (year + 1 if mon < 6 and year == 2026 else year))
        return f'{y:04d}-{mon:02d}-{int(m.group(2)):02d}'
    m = re.match(r'^(\d{1,2})\b', s)
    if m and ref_month:
        y, mon = ref_month
        return f'{y:04d}-{mon:02d}-{int(m.group(1)):02d}'
    return None

def series_of(q):
    if not q: return None
    r, i = bool(REC.search(q)), bool(INI.search(q))
    return 'receptiveness' if r and not i else 'initiation' if i and not r else None

SCORE_CELL = re.compile(r'^\s*([+\-−]?\s?[0-2])\s*$')
def score_of(text):
    m = SCORE_CELL.match(text.replace('−', '-'))
    return int(m.group(1).replace(' ', '')) if m else None

def label_of(text):
    t = text.strip().split(' — ')[0].split(' - ')[0].strip().rstrip('.')
    return t if t and len(t) <= 40 and not re.search(r'\d', t) else None

def ts_from_name(path):
    m = re.search(r'(\d{8})[-T](\d{4,6})', os.path.basename(path))
    if not m: return None, None
    d, t = m.group(1), m.group(2).ljust(6, '0')
    return f'{d[:4]}-{d[4:6]}-{d[6:]}T{t[:2]}:{t[2:4]}:{t[4:]}-08:00', 'filename'

def header_ts(text):
    m = re.search(r'Timestamp:\s*(\d{4}-\d{2}-\d{2}T[\d:.]+[+-]\d{2}:\d{2})', text)
    if m: return m.group(1), 'recorded'
    m = re.search(r'Timestamp:\s*(\d{4}-\d{2}-\d{2})\b\s*([^\n(]*)', text)
    return (m.group(1), 'date_only' + (' (' + m.group(2).strip()[:30] + ')' if m.group(2).strip() else '')) if m else (None, None)

# ---- record builder ---------------------------------------------------------------------
records, readings, excluded, discrepancies = [], [], [], []

def add_reading(*, source, kind, reading_id, spread, drawn, precision, question_by_series, positions, method, note=None):
    """positions: list of dict(series, target, target_label, card, orientation, score, label, interpretation, question, deck)."""
    pos = []
    for p in positions:
        if not p.get('card') or not p.get('series') or not p.get('target'):
            discrepancies.append(dict(readingId=reading_id, target=p.get('target'), series=p.get('series'), field='unparsed position', values=[str(p.get('card')), (p.get('question') or '')[:80]], sources=source[:1])); continue
        if p['card'] not in DECK:
            discrepancies.append(dict(readingId=reading_id, target=p['target'], series=p['series'], field='card name', values=[p['card']], sources=source[:1]))
        dup = next((x for x in pos if (x['series'], x['target'], x['card'], x['orientation']) == (p['series'], p['target'], p['card'], p['orientation'])), None)
        if dup:   # same position written twice in one source (e.g. table + execution output): merge, never double-count
            for f in ('score', 'label', 'interpretation', 'method', 'deck'):
                if dup.get(f) is None and p.get(f) is not None: dup[f] = p[f]
            continue
        clash = next((x for x in pos if (x['series'], x['target']) == (p['series'], p['target'])), None)
        if clash:
            discrepancies.append(dict(readingId=reading_id, target=p['target'], series=p['series'], field='two different cards for one date in one reading', values=[clash['card'], p['card']], sources=source[:1]))
        pos.append(p)
    if not pos: return
    readings.append(dict(source=source, kind=kind, readingId=reading_id, spread=spread, drawn=drawn, precision=precision,
                         questions=question_by_series, positions=pos, method=method, note=note))

def md_series_questions(text):
    out = {}
    for line in text.split('\n'):
        if '?' in line or re.search(r'question', line, re.I) or re.match(r'^\s*(?:\*\*)?[A-Z]{2}\d{2}(?:\*\*)?\s*(?:—|:)', line):
            s = series_of(line)
            if s and s not in out:
                q = re.sub(r'^.*?(What|How|Will|Is|Would)\b', r'\1', line.strip('#*- ')).strip()
                out[s] = q[:400]
    return out

# ---- JSON sources -------------------------------------------------------------------------
def j_text(v):
    if isinstance(v, str): return v
    if isinstance(v, dict): return ' '.join(str(x) for x in v.values() if isinstance(x, str))
    return None

def from_json(path, d):
    base_ts = d.get('timestamp') or d.get('start') or (d.get('date') and d.get('time') and (d['time'] if 'T' in str(d['time']) else f"{d['date']}T{d['time']}"))
    drawn, prec = (str(base_ts), 'recorded') if base_ts else ts_from_name(path)
    rid = d.get('id') or d.get('batch_id') or os.path.basename(path)[:-5]
    if d.get('schema') == 'supplementary-batch-v1':                    # service / protected SUP-COMM28
        heat = None
        hp = f"reports/supplementary/{d['id']}-heatmap-v1.json"
        if os.path.exists(os.path.join(ROOT, hp)): heat = (hp, json.load(open(os.path.join(ROOT, hp))))
        pos = []
        for s in d['spreads']:
            for p in s['positions']:
                q = p['question']
                if not re.match(r'\d{4}-\d{2}-\d{2} \| ', q): continue
                target = q[:10]; ser = series_of(q)
                sc, lab, meth = p.get('labelScore'), p.get('label'), 'service-label-v1' if 'labelScore' in p else None
                if sc is None and heat:
                    for row in heat[1].get('rows', []):
                        if row.get('date') == target:
                            cell = row.get('receptiveness' if ser == 'receptiveness' else 'initiative') or row.get(ser) or {}
                            if isinstance(cell, dict) and cell.get('card') == p['card']:
                                sc, lab, meth = cell.get('score'), cell.get('label'), 'heatmap-v1-provisional-display-mapping'
                pos.append(dict(series=ser, target=target, card=p['card'], orientation=p['orientation'], score=sc, label=lab,
                                interpretation=p.get('interpretation'), question=q[13:], deck=s['deckSession'], method=meth))
        add_reading(source=[path] + ([heat[0]] if heat else []), kind='service', reading_id=d['id'], spread='COMM28',
                    drawn=d['timestamp'], precision='recorded', question_by_series={}, positions=pos, method=None)
        return True
    groups = d.get('records') if isinstance(d.get('records'), list) else [d] if isinstance(d.get('positions'), list) else []
    pos = []
    for g in groups:
        if not isinstance(g, dict) or not isinstance(g.get('positions'), list): continue
        gq = g.get('question') or (d.get('definition') or {}).get('question') if isinstance(d.get('definition'), dict) else g.get('question')
        for p in g['positions']:
            if not isinstance(p, dict): continue
            q = p.get('question') or g.get('question') or ''
            ser = series_of(q) or series_of(g.get('kind') or '') or series_of(g.get('spread') or '')
            target = p.get('date') or (parse_date(re.sub(r'^.*?receptiveness:\s*', '', q, flags=re.I)) if re.search(r'\w+ \d{1,2}, \d{4}', q) else None)
            if not ser or not target: continue
            c = card_in(str(p.get('card', '')))
            field = next((f for f in ('score', 'qualitativeRating', 'rating') if isinstance(p.get(f), int) and not isinstance(p.get(f), bool)), None)
            sc = p[field] if field else None
            lab = p.get('qualitativeRating') or p.get('rating') or p.get('qualitativeLabel') or p.get('label')
            lab = j_text(lab) if not isinstance(lab, (int, float)) else lab
            if isinstance(lab, (int, float)): lab = None
            it = j_text(p.get('interpretation')) or ''
            if not lab and sc is None:
                mm = re.match(r'^([A-Z][a-z]+(?: [a-z]+)?) — ', it)
                if mm: lab = mm.group(1)
            pos.append(dict(series=ser, target=str(target)[:10], card=c[0] if c else p.get('card'), orientation=ORIENT.get(str(p.get('orientation', '')).lower()),
                            score=sc, label=(label_of(lab) if isinstance(lab, str) else None), interpretation=j_text(p.get('interpretation')),
                            question=q, deck=g.get('deckSession') or g.get('deck_session') or d.get('deckSession'),
                            method={'score': 'provisional-integer', 'qualitativeRating': 'qualitative-rating-integer', 'rating': 'provisional-interpretive-rating'}.get(field) if sc is not None else 'qualitative-label' if lab else None))
    if pos:
        add_reading(source=[path], kind='json', reading_id=rid, spread=d.get('spread') or '+'.join(sorted({str(g.get('spread') or g.get('kind')) for g in groups if isinstance(g, dict)})),
                    drawn=drawn, precision=prec, question_by_series={}, positions=pos, method=None)
        return True
    return False

# ---- Markdown sources ---------------------------------------------------------------------
def from_md(path, text, section_date=None, reading_id=None, drawn=None, precision=None):
    qs = md_series_questions(text)
    if not qs: return False
    if not drawn: drawn, precision = header_ts(text)
    if not drawn: drawn, precision = ts_from_name(path)
    rid = reading_id or (re.search(r'Reading ID(?: / deck session)?:\s*(\S+)', text) or re.search(r'Batch ID:\s*(\S+)', text) or [None, os.path.basename(path)[:-3]])[1]
    year = int((drawn or '2026')[:4])
    # Column order for two-series tables (CR14 = initiation, RC14 = receptiveness by question text in the file).
    ids = {}
    for line in text.split('\n'):
        m = re.match(r'^\s*(?:\*\*)?([A-Z]{2}\d{2})(?:\*\*)?\s*(?:—|:|-)\s*(.+)$', line)
        if m and series_of(m.group(2)): ids[m.group(1)] = series_of(m.group(2))
    pos, two = [], None
    single = qs.get('receptiveness') and not qs.get('initiation') and 'receptiveness' or qs.get('initiation') and not qs.get('receptiveness') and 'initiation'
    section = None
    for line in text.split('\n'):
        h = re.match(r'^#+\s*(.*)', line)
        if h:
            section = series_of(h.group(1)) or section
            if re.search(r'python|output|code', h.group(1), re.I): section = 'STOP'
            continue
        if section == 'STOP' or line.startswith('```'): continue
        hdr = [c.strip() for c in line.strip().strip('|').split('|')]
        if len(hdr) >= 3 and hdr[0].lower() in ('date', 'day'):
            cols = [ids.get(re.match(r'([A-Z]{2}\d{2})', c).group(1)) if re.match(r'([A-Z]{2}\d{2})', c) else None for c in hdr]
            two = [c for c in cols if c] if sum(1 for c in cols if c) >= 2 else None
            continue
        cells = [c.strip() for c in line.strip().strip('|').split('|')]
        if len(cells) < 2:
            m = re.match(r'^\s*(?:[-*]\s*)?((?:[A-Z][a-z]+day,?\s+)?[A-Z][a-z]+\.? \d{1,2}(?:, \d{4})?|\d{4}-\d{2}-\d{2})\s*(?:—|–|:|-)\s*(.+)$', line)
            if not m or not card_in(m.group(2)): continue
            c0 = card_in(m.group(2)); rest0 = m.group(2)[c0[2]:].lstrip(' :—-')
            cells = [m.group(1), m.group(2)[:c0[2]], rest0]
        # optional leading position number and "Communication receptiveness: December 8, 2026" question cell
        if re.fullmatch(r'\d{1,2}', cells[0]) and len(cells) > 2 and parse_date(re.sub(r'^[^:]*:\s*', '', cells[1]), year):
            q = cells[1]; cells = [re.sub(r'^[^:]*:\s*', '', cells[1])] + cells[2:]
        elif re.match(r'^communication in \d+ days', cells[0], re.I):
            cells = cells[1:]
        target = parse_date(cells[0], year)
        if not target: continue
        rest = cells[1:]
        chunks = [rest] if not two else None
        if two:   # split remaining cells at each card occurrence
            chunks, cur = [], []
            for c in rest:
                if CARD_OR.match(c.strip()) and cur and any(CARD_OR.match(x.strip()) for x in cur): chunks.append(cur); cur = []
                cur.append(c)
            chunks.append(cur)
        for k, ch in enumerate(chunks):
            ser = two[k] if two and k < len(two) else (section if section in ('receptiveness', 'initiation') else single)
            if not ser: continue
            joined = ' | '.join(ch)
            c = card_in(joined)
            if not c: continue
            card, o, end = c
            tail = joined[end:]
            if o is None:
                m = re.match(r'\s*\|\s*(U|R|Upright|Reversed)\b', tail, re.I)
                if m: o = ORIENT[m.group(1).lower()]; tail = tail[m.end():]
            cellsr = [x.strip() for x in tail.split('|') if x.strip()]
            sc, lab, interp = None, None, []
            m = re.match(r'^\s*([+\-−]\s?[0-2]|0)\b\s*(.*)$', tail.replace('|', ' ', 1).strip())
            for x in cellsr:
                if sc is None and score_of(x) is not None: sc = score_of(x); continue
                if lab is None and sc is None and label_of(x) and len(x) < 40 and x.lower() not in ('original', 'clarifier', 'true', 'false'): lab = label_of(x); continue
                if x.lower() in ('original', 'true', 'false') or re.fullmatch(r'D\d\d', x): continue
                interp.append(x)
            if sc is None and m and len(cellsr) <= 1:
                sc = int(m.group(1).replace('−', '-').replace(' ', '')); interp = [m.group(2)]
            if lab is None and interp and ' — ' in interp[0] and label_of(interp[0]):
                lab = label_of(interp[0])
            pos.append(dict(series=ser, target=target, card=card, orientation=o, score=sc, label=lab,
                            interpretation=' | '.join(interp) or None, question=qs.get(ser), deck=None,
                            method='provisional-integer' if sc is not None else 'qualitative-label' if lab else None))
    if pos:
        add_reading(source=[path], kind='md', reading_id=rid, spread=None, drawn=drawn, precision=precision, question_by_series=qs, positions=pos, method=None)
        return True
    return False

def from_compact(path, line, series, question, drawn, precision, rid):
    """Dec 6-7 compact lists: 'Dec 6 Seven of Wands U; 7 King of Cups R; ...'."""
    body = line.split(':', 1)[1] if ':' in line.split(' Dec ')[0] else line
    pos, month = [], None
    for part in [p.strip(' .') for p in body.split(';') if p.strip(' .')]:
        m = re.match(r'^(?:([A-Za-z]{3,9})\s+)?(\d{1,2})\s+(.*)$', part)
        if not m: continue
        if m.group(1): month = (2026 if MONTHS[m.group(1)[:3].lower()] > 6 else 2027, MONTHS[m.group(1)[:3].lower()])
        c = card_in(m.group(3))
        if not c or not month: continue
        day = int(m.group(2))
        if pos and day < int(pos[-1]['target'][8:]): month = (month[0] + (month[1] == 12), 1 if month[1] == 12 else month[1] + 1)
        pos.append(dict(series=series, target=f'{month[0]:04d}-{month[1]:02d}-{day:02d}', card=c[0], orientation=c[1], score=None, label=None,
                        interpretation=None, question=question, deck=None, method=None))
    add_reading(source=[path], kind='legacy-compact', reading_id=rid, spread=None, drawn=drawn, precision=precision,
                question_by_series={series: question}, positions=pos, method=None)

# ---- discovery --------------------------------------------------------------------------
def files():
    out = subprocess.check_output(['git', '-C', ROOT, 'ls-files', 'readings', 'sources/2026-12-06-07']).decode().split('\n')
    return [f for f in out if f.endswith(('.json', '.md')) and '/raw/' not in f]

COMMISH = re.compile(r'receptiv|reestablish|initiat\w* (?:some form of )?communication|communication', re.I)
DATEISH = re.compile(r'\b(20\d\d-\d\d-\d\d|Dec(?:ember)? \d{1,2}|Jan(?:uary)? \d{1,2})\b')
scanned = 0
for f in files():
    p = os.path.join(ROOT, f); text = open(p, errors='ignore').read(); scanned += 1
    base = os.path.basename(f)
    if re.match(r'(D2-|TRACK|MIRROR|BATCH|MANUAL|HAND)', base): continue
    if not (COMMISH.search(text) and DATEISH.search(text)): continue
    if f.startswith('sources/'):
        continue  # handled below (one curated legacy source, the rest are copies)
    if f.endswith('.json'):
        try: d = json.load(open(p))
        except Exception: excluded.append(dict(path=f, reason='unparseable JSON')); continue
        if not from_json(f, d): excluded.append(dict(path=f, reason='communication wording present but no date-targeted receptiveness/initiation positions'))
    else:
        if not from_md(f, text): excluded.append(dict(path=f, reason='communication wording present but no date-targeted receptiveness/initiation positions'))

# Dec 6-7 legacy archive (single deduplicated source; other files in that folder are copies of it).
LEG = 'sources/2026-12-06-07/master-archive-full.md'
lt = open(os.path.join(ROOT, LEG)).read().split('\n')
for i, line in enumerate(lt):
    if line.startswith('Dec 6 ') and i and 'Daily apology receptiveness' in lt[i - 1]:
        from_compact(LEG, line, 'receptiveness', 'Daily apology receptiveness (assuming silence until selected day)', '2026-12-06', 'date_only', 'LEGACY-20261206-daily-apology-receptiveness')
    if line.startswith('21-day apology receptiveness:'):
        from_compact(LEG, line, 'receptiveness', '21-day apology receptiveness', '2026-12-07', 'date_only', 'LEGACY-20261207-21-day-apology-receptiveness')
blk = '\n'.join(lt)
m = re.search(r'## 20261207-2026-CR14\n(.*?)(?=\n## )', blk, re.S)
if m:
    from_md(LEG, '## 20261207-2026-CR14\nQuestion: Communication receptiveness\n' + m.group(1), reading_id='20261207-2026-CR14', drawn='2026-12-07T20:26:00-08:00', precision='approximate_time_assumed_pm')

# ---- execution records: provenance for archived readings; runs without an archived reading are reported
inv = [f for f in subprocess.check_output(['git', '-C', ROOT, 'ls-files', 'execution-inventory']).decode().split('\n') if f]
inv_dirs = {}
for f in inv:
    parts = f.split('/')
    if len(parts) >= 4: inv_dirs.setdefault(parts[2], []).append(f)
execution_only = []
for name, fs in sorted(inv_dirs.items()):
    if not re.match(r'(CM28|COM28|COMM28|CR14|RC14|CR21|RC21)', name): continue
    hit = [r for r in readings if r['readingId'] == name]
    if hit:
        for r in hit: r['source'] += [x for x in sorted(fs) if x not in r['source']]
    else:
        st = 'unknown'
        for x in fs:
            try:
                j = json.load(open(os.path.join(ROOT, x)))
                if j.get('failed') is True or (j.get('patch') or {}).get('failed') is True: st = 'failed execution (no cards returned)'
            except Exception: pass
        execution_only.append(dict(id=name, files=sorted(fs), status=st))

# ---- dedup, ids, records ------------------------------------------------------------------
def sig(r): return tuple(sorted((p['series'], p['target'], p['card'], p['orientation'] or '?') for p in r['positions']))
merged = {}
for r in readings:
    k = sig(r)
    if k in merged:
        m0 = merged[k]; m0['source'] += [s for s in r['source'] if s not in m0['source']]; m0['duplicateOf'] = m0.get('duplicateOf', []) + [r['readingId']]
        for a, b in zip(sorted(m0['positions'], key=lambda p: (p['series'], p['target'])), sorted(r['positions'], key=lambda p: (p['series'], p['target']))):
            for fld in ('score', 'label'):
                if a.get(fld) is None and b.get(fld) is not None: a[fld] = b[fld]; a['method'] = a.get('method') or b.get('method')
                elif a.get(fld) is not None and b.get(fld) is not None and a[fld] != b[fld]:
                    discrepancies.append(dict(readingId=m0['readingId'], target=a['target'], series=a['series'], field=fld, values=[a[fld], b[fld]], sources=[m0['source'][0], r['source'][0]]))
    else: merged[k] = r
out_readings = sorted(merged.values(), key=lambda r: (str(r['drawn']), r['readingId']))
lines = []
for r in out_readings:
    key = hashlib.sha256(json.dumps(sig(r)).encode()).hexdigest()[:16]
    r['readingKey'] = 'COMMH-' + key
    seen = {}
    for p in sorted(r['positions'], key=lambda p: (p['series'], p['target'], p.get('target_label') or '')):
        n = seen[(p['series'], p['target'])] = seen.get((p['series'], p['target']), 0) + 1
        if n > 1: discrepancies.append(dict(readingId=r['readingId'], target=p['target'], series=p['series'], field='target', values=['repeated target date within one reading'], sources=r['source'][:1]))
        lines.append(dict(recordId=f"{r['readingKey']}:{p['series']}:{p['target']}:{n}", readingKey=r['readingKey'], readingId=r['readingId'], series=p['series'],
                          targetDate=p['target'], drawnAt=r['drawn'], drawnAtPrecision=r['precision'], card=p['card'], orientation=p['orientation'],
                          score=p['score'], scoreLabel=p['label'], scoringMethod=p.get('method') or ('none' if p['score'] is None and p['label'] is None else None),
                          question=p.get('question'), deckSession=p.get('deck'), interpretation=p.get('interpretation'),
                          sources=[dict(path=s, blob=blob(s)) for s in r['source']]))
audit = dict(schema='communication-history-audit-v1', filesScanned=scanned,
             discovered=len(readings), imported=len(out_readings), duplicates=len(readings) - len(out_readings),
             incomplete=sum(1 for r in out_readings if any(p['score'] is None and p['label'] is None for p in r['positions'])),
             positions=len(lines), missingScores=sum(1 for x in lines if x['score'] is None),
             missingScoreAndLabel=sum(1 for x in lines if x['score'] is None and x['scoreLabel'] is None),
             missingOrientation=sum(1 for x in lines if not x['orientation']),
             approximateDrawTimes=sum(1 for r in out_readings if r['precision'] not in ('recorded',)),
             bySeries={s: sum(1 for x in lines if x['series'] == s) for s in ('receptiveness', 'initiation')},
             coverage=dict(firstDraw=min(str(r['drawn']) for r in out_readings), lastDraw=max(str(r['drawn']) for r in out_readings),
                           firstTarget=min(x['targetDate'] for x in lines), lastTarget=max(x['targetDate'] for x in lines)),
             readings=[dict(readingKey=r['readingKey'], readingId=r['readingId'], drawnAt=r['drawn'], precision=r['precision'], kind=r['kind'],
                            positions={s: sum(1 for p in r['positions'] if p['series'] == s) for s in ('receptiveness', 'initiation')},
                            scored=sum(1 for p in r['positions'] if p['score'] is not None), labelled=sum(1 for p in r['positions'] if p['label'] is not None),
                            sources=r['source'], mergedCopies=r.get('duplicateOf', [])) for r in out_readings],
             excluded=excluded, discrepancies=discrepancies, executionOnly=execution_only,
             notSearched=['service SQLite (runtime copy only; every service reading is also archived in readings/)', 'ChatGPT/Claude conversation exports not present in the archive'])
if '--write' in sys.argv:
    os.makedirs(os.path.join(ROOT, OUT), exist_ok=True)
    with open(os.path.join(ROOT, OUT, 'records.jsonl'), 'w') as fh:
        for x in lines: fh.write(json.dumps(x, ensure_ascii=False, sort_keys=True) + '\n')
    with open(os.path.join(ROOT, OUT, 'audit.json'), 'w') as fh: json.dump(audit, fh, indent=2, ensure_ascii=False); fh.write('\n')
print(json.dumps({k: v for k, v in audit.items() if k not in ('readings', 'excluded', 'discrepancies')}, indent=1))
for r in audit['readings']: print(str(r['drawnAt'])[:19], r['readingId'][:44].ljust(44), r['positions'], 'scored', r['scored'], 'lab', r['labelled'], 'copies', len(r['mergedCopies']), r['sources'][0][-50:])
print('executionOnly', execution_only)
print('excluded', len(excluded)); [print('  ', e['path']) for e in excluded]
print('discrepancies', len(discrepancies)); [print('  ', d) for d in discrepancies[:20]]
