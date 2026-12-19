import json,re,os,subprocess,collections,sys
os.chdir('/home/claude/tarot-log')
missing=[r[1] for r in json.load(open('/home/claude/work/cat/missing.json'))]
files=[f for f in subprocess.check_output(['git','ls-files','readings','definitions/spread-definitions-v1.md']).decode().split('\n') if f.endswith(('.md','.txt','.json'))]
blob=lambda p:subprocess.check_output(['git','hash-object','./'+p]).decode().strip()
CARDTAIL=re.compile(r'\s*(?:—|–| - |\|)\s*(?:The )?(?:Ace|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Page|Knight|Queen|King|Fool|Magician|High Priestess|Empress|Emperor|Hierophant|Lovers|Chariot|Strength|Hermit|Wheel|Justice|Hanged|Death|Temperance|Devil|Tower|Star|Moon|Sun|Judg|World)\b.*$')
def clean(q):
    q=re.sub(r'^\*\*|\*\*$','',q.strip())
    if '?' in q: q=q[:q.index('?')+1]
    else: q=CARDTAIL.sub('',q)
    return q.strip().strip('*').strip()
found=collections.defaultdict(list)   # id -> [(questions, path, method)]
for f in files:
    if re.search(r'clarif|-CL\d', os.path.basename(f), re.I): continue
    t=open(f,errors='ignore').read()
    ids_here=[i for i in missing if re.search(r'\b'+re.escape(i)+r'\b',t) or i in f]
    if not ids_here: continue
    # 1. program literals: "ID": [ "q", ... ]  or questions=[...] in a single-ID file
    for i in ids_here:
        for m in re.finditer(r'["\']'+re.escape(i)+r'(?:-v\d+)?["\']\s*:\s*\[(.*?)\]',t,re.S):
            qs=re.findall(r'"((?:[^"\\]|\\.)+)"',m.group(1))
            if len(qs)>=1 and all('?' in q or len(q)>12 for q in qs): found[i].append((qs,f,'program'))
    fn_ids=[i for i in missing if re.search(r'(^|[-_])'+re.escape(i)+r'($|[-_.])',os.path.basename(f))]
    if len(fn_ids)==1:
        # one question drawn as a single card, recorded as 'Question:' / 'Exact draw question:' and in the program
        qline=re.search(r'^(?:Exact draw question|Exact question|Question):\s*(.+\?)\s*$',t,re.M); qprog=re.search(r'\bquestion\s*=\s*"([^"]+\?)"',t)
        if qline and (t.count(qline.group(1).strip())>=2) and not re.search(r'\bquestions?\s*=\s*[\[{(]',t):
            found[fn_ids[0]].append(([qline.group(1).strip()],f,'program+header'))
        for m in re.finditer(r'\b(?:questions|QUESTIONS|qs)\s*=\s*\[(.*?)\]',t,re.S):
            qs=re.findall(r'"((?:[^"\\]|\\.)+)"',m.group(1))
            if qs and all(not re.fullmatch(r'[A-Z0-9_-]+',q) for q in qs): found[fn_ids[0]].append((qs,f,'program'))
    fn_ids=[i for i in missing if re.search(r'(^|[-_])'+re.escape(i)+r'($|[-_.])',os.path.basename(f))]
    if f.endswith('.json'):
        try: d=json.load(open(f))
        except Exception: d=None
        def walk(x):
            if isinstance(x,dict):
                sp=x.get('spread') or x.get('spreadId')
                for lk in ('positions','cards','records'):
                    pos=x.get(lk)
                    if isinstance(sp,str) and isinstance(pos,list) and pos and all(isinstance(p,dict) and isinstance(p.get('question'),str) for p in pos):
                        key=next((i for i in missing if sp==i or sp.startswith(i+'-')),None)
                        if key: found[key].append(([p['question'] for p in pos],f,'json'))
                for v in x.values(): walk(v)
            elif isinstance(x,list):
                for v in x: walk(v)
        if d is not None: walk(d)
        if isinstance(d,dict) and isinstance(d.get('question'),str) and d.get('card') and fn_ids: found[fn_ids[0]].append(([d['question']],f,'json'))
    # tuples in the program: ("ID", "question", ["position label", ...])
    for m in re.finditer(r'\(\s*"(?:PA-)?([A-Z]{2,7}\d{2,3})"\s*,\s*"([^"]+\?)"\s*,\s*\[(.*?)\]\s*\)',t,re.S):
        if m.group(1) in missing:
            labels=re.findall(r'"([^"]+)"',m.group(3))
            found[m.group(1)].append(([m.group(2)]+labels,f,'program-tuple'))
    # 2. sections headed by the id
    lines=t.split('\n')
    for i in ids_here:
        for k,line in enumerate(lines):
            if line.startswith('#') and re.search(r'\b'+re.escape(i)+r'\b',line):
                lvl=len(line)-len(line.lstrip('#'));qs=[]
                for x in lines[k+1:]:
                    if x.startswith('#'):
                        l2=len(x)-len(x.lstrip('#'));numbered=bool(re.match(r'#+\s*\d+\.',x))
                        other=[j for j in re.findall(r'\b[A-Z]{2,7}\d{2,3}\b',x) if j!=i]
                        if other or (l2<=lvl and not numbered): break
                    if re.search(r'python|output|summary|clarif',x,re.I) and x.startswith('#'): break
                    m=re.match(r'^(?:#+\s*)?(?:\*\*)?(\d{1,2})[.)]\s+(.+)$',x) or re.match(r'^\|?\s*(\d{1,2})\s*\|\s*([^|]+)\|',x)
                    if m:
                        q=clean(m.group(2))
                        if q and ('?' in q or q.endswith(':') is False and len(q)>15) and int(m.group(1))==len(qs)+1: qs.append(q)
                        elif int(m.group(1))==1 and qs: break
                if len(qs)>=1 and sum('?' in q for q in qs)>=len(qs)*0.6: found[i].append((qs,f,'section'))
out={}
for i in missing:
    vs=collections.OrderedDict()
    for qs,f,how in found.get(i,[]):
        k=json.dumps(qs); vs.setdefault(k,{'questions':qs,'sources':[],'methods':set()})
        if f not in vs[k]['sources']: vs[k]['sources'].append(f)
        vs[k]['methods'].add(how)
    out[i]=[{'questions':v['questions'],'sources':v['sources'],'methods':sorted(v['methods'])} for v in vs.values()]
json.dump(out,open('/home/claude/work/cat/extracted.json','w'),indent=1)
for i,vs in out.items():
    print(i.ljust(11),'none' if not vs else ' / '.join(f"{len(v['questions'])}q {'+'.join(v['methods'])} x{len(v['sources'])}" for v in vs))
