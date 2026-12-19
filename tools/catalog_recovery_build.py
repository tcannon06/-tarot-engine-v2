import json,re,os,subprocess,collections
os.chdir('/home/claude/tarot-log')
P='definitions/supplemental-spread-index-v1.json';c=json.load(open(P))
ex=json.load(open('/home/claude/work/cat/extracted.json'))
blob=lambda p:subprocess.check_output(['git','hash-object','./'+p]).decode().strip()
have={s['spread'] for s in c['spreads']}
COMM_ALIAS={'CR14','RC14','CM28','COM28','COMM28','CR14 initiation'}
UNRESOLVED={'DAILY13':'recovered record says the exact position questions are unavailable (cards preserved in readings/2026-12-08/20261208-timing-recovery-addendum-02.md)',
 'DAILY14':'11:53 AM Dec 8 daily sequence: exact question unavailable per the recovery record (cards preserved)',
 'WEEK13':'exact original question wording not recovered per the recovery record (cards and position labels preserved)',
 'TIMING09':'exact question and position definitions unavailable per the recovery record (cards preserved)',
 'APOLOGY04':'exact question unavailable per the recovery record (cards preserved)',
 'CR21':'21-day dated communication reading (Dec 9–29 dates in every position); kept in communication history; no repeatable 21-day template exists yet',
 'RC21':'21-day dated communication reading (Dec 9–29 dates in every position); kept in communication history; no repeatable 21-day template exists yet',
 'COM04':'dated one-card communication-timing questions (7/14/21/30 days from Dec 10); kept in communication history'}
SKIP_ONEOFF={'PHOTO01','single'}
added,report_comp=[],{}
for i,vs in ex.items():
    if i in COMM_ALIAS or i in UNRESOLVED or i in SKIP_ONEOFF or not vs: continue
    prog=[v for v in vs if any(m.startswith('program') or m=='json' for m in v['methods'])]
    tup=[v for v in vs if 'program-tuple' in v['methods']]
    vs2=tup or prog or vs
    if len(vs2)>1: print('AMBIGUOUS',i,[len(v['questions']) for v in vs2]); continue
    v=vs2[0];tuple_='program-tuple' in v['methods']
    qs=v['questions'][1:] if tuple_ else v['questions']
    srcs=sorted({s for x in vs for s in x['sources'] if json.dumps(x['questions'])==json.dumps(v['questions'])} | set(v['sources']))
    agree=sum(1 for x in vs if x['questions']==v['questions'])
    sid=i
    assert sid not in have,sid
    e={'spread':sid,'title':sid,'cardCount':len(qs),'positions':[{'position':n+1,'question':q} for n,q in enumerate(qs)],
       **({'spreadQuestion':v['questions'][0]} if tuple_ else {}),
       'source':{'kind':'recovered_from_archive','recoveredAt':'2026-12-18','files':[{'path':p,'blob':blob(p)} for p in srcs[:12]],
                 'extraction':sorted({m for x in vs for m in x['methods']}),'independentAgreement':len(srcs) if len(srcs)>1 else agree},
       'family':sid,'recovered':True,'historical':True,'requiresVersionResolution':False,'dateSpecific':False,'questionApproval':'historical_archived',
       'note':'Questions exactly as recorded in the archived reading(s); historical definition, no new approval needed.'}
    c['spreads'].append(e);added.append(sid);have.add(sid)
# Composite batch names -> component spreads (find_supplemental returns the components).
def comps(path):
    t=open(path,errors='ignore').read()
    ids=[]
    for m in re.finditer(r'\b([A-Z]{2,7}\d{2,3})(?:-(?:v\d+|custom-v\d+))?\b',t):
        k=m.group(0)
        hit=k if k in have else m.group(1) if m.group(1) in have else None
        if hit and hit not in ids: ids.append(hit)
    return ids
BATCH={'APOLOGY24':'readings/2026-12-09/20261209-211832-APOLOGY24.md','APOLOGY28':'readings/2026-12-09/20261209-141324-APOLOGY28.md',
 'EXP16':'readings/2026-12-13/EXP16-36f8b088c7bd.json','FPPA12':'readings/2026-12-13/FPPA12-72d16bf9842c.json','CUSTOM57':'readings/2026-12-11/20261211-202759-CUSTOM57-f1cff69e5a79.md'}
c['batchAliases']=c.get('batchAliases',[])
for b,pth in BATCH.items():
    cs=[x for x in comps(pth) if x!=b]
    c['batchAliases'].append({'alias':b,'components':cs,'source':{'path':pth,'blob':blob(pth)},'note':'Batch name used for several spreads drawn together; draw its components.'})
    report_comp[b]=cs
c['batchAliases'].append({'alias':'MULTI143','components':[],'source':{'path':'readings/2026-12-14/MULTI143-20261214-1505-01.json','blob':blob('readings/2026-12-14/MULTI143-20261214-1505-01.json')},'note':'Standard 11 mirror batch (MIRROR-* spreads); not a supplemental spread.'})
for b,pth in {'FTM09':'readings/2026-12-13/FTM09-4e07bafeb118.json','SNAP03':'readings/2026-12-13/SNAP03-3b9cd846df4e.json'}.items():
    c['batchAliases'].append({'alias':b,'components':[],'source':{'path':pth,'blob':blob(pth)},'note':'Batch of separate one-card questions; each question is in the reading record, not a reusable spread.'})
b=[x for x in c['bundles'] if x['bundle']=='COMM28'][0]
for a in ['cr14','rc14','cr14 rc14','cr14-rc14']:
    if a not in b['aliases']: b['aliases'].append(a)
c['historicalPolicy']={'active':True,'decidedAt':'2026-12-18','decision':'Historical spreads that already exist should not require new question approval simply because they were omitted from the current catalog.',
  'appliesTo':'catalog entries with recovered: true, whose questions are exactly as recorded in the archive. New or changed questions still need explicit approval.'}
json.dump(c,open(P,'w'),indent=2,ensure_ascii=False);open(P,'a').write('\n')
json.dump({'added':added,'batches':report_comp,'unresolved':UNRESOLVED},open('/home/claude/work/cat/report.json','w'),indent=1)
print(len(added),'added');print(added);print(report_comp)
