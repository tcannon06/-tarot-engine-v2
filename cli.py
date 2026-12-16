import argparse, json
from pathlib import Path
from engine import db_open, register, capture, complete, verify, report, invalidate, status, backup
from migration import reconcile, compact_bundle
def load(p): return json.loads(Path(p).read_text())
def main():
    p=argparse.ArgumentParser();p.add_argument("--db",required=True)
    s=p.add_subparsers(dest="command",required=True)
    for name,fields in {"register":["bundle"],"capture":["config","id"],"complete":["id","submission"],"verify":["id"],"report":["dataset","config"],"invalidate":["id","reason"],"status":["id"],"backup":["output"],"migrate":["source","ref"],"convert":["definition","registry","matrix","dataset","output"]}.items():
        sub=s.add_parser(name)
        for field in fields: sub.add_argument(field)
        if name=="migrate":sub.add_argument("--apply",action="store_true")
    a=p.parse_args()
    if a.command=="convert":
        b=compact_bundle(load(a.definition),load(a.registry),load(a.matrix),a.dataset)
        output=Path(a.output).resolve()
        if output.is_relative_to(Path(__file__).resolve().parent):raise ValueError("Private output must be outside source checkout")
        with output.open("x") as f: json.dump(b,f,ensure_ascii=False)
        result={"output":str(output)}
    elif a.command=="migrate" and not a.apply:
        result=reconcile(a.source,a.ref)
    else:
        db=db_open(a.db)
        try:
            match a.command:
                case "register":result={"configHash":register(db,load(a.bundle))}
                case "capture":result=capture(db,a.config,a.id)
                case "complete":result=complete(db,a.id,load(a.submission))
                case "verify":result=verify(db,a.id)
                case "report":result=report(db,a.dataset,a.config)
                case "invalidate":result=invalidate(db,a.id,a.reason)
                case "status":result=status(db,a.id)
                case "backup":result=backup(db,a.output)
                case "migrate":result=reconcile(a.source,a.ref,db)
        finally:db.close()
    print(json.dumps(result,ensure_ascii=False))
if __name__=="__main__":main()
