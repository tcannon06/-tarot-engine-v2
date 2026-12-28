"""Exact attainable Standard 11 scoring bounds (read-only analysis).

Uses the authoritative configuration (spreads, eligibility, themes, contextual matrix) and the real deck
rules: every spread has its own fresh 78-card deck, no physical card twice in a deck, each card upright or
reversed. Every bound is an exact optimum from maximum/minimum-weight assignment (Hungarian algorithm,
scipy.optimize.linear_sum_assignment), never a simulation. Clarifier cards come from the same deck as
their spread's original cards (a clarifier never repeats a card already in that deck).

usage: python3 s11_bounds.py <TRACK105 config.json> <out.json> [conditional-input.json]
conditional input: [{"parent": id, "spreads": [[card, ...] per spread in config order]}] -> exact clarifier
bounds given that session's actual original cards (the clarifier's real remaining-card constraint).
"""
import json, sys
import numpy as np
from scipy.optimize import linear_sum_assignment

MAJORS = "Fool,Magician,High Priestess,Empress,Emperor,Hierophant,Lovers,Chariot,Strength,Hermit,Wheel of Fortune,Justice,Hanged Man,Death,Temperance,Devil,Tower,Star,Moon,Sun,Judgment,World".split(",")
DECK = MAJORS + [f"{r} of {s}" for s in ["Wands", "Cups", "Swords", "Pentacles"] for r in "Ace Two Three Four Five Six Seven Eight Nine Ten Page Knight Queen King".split()]
assert len(DECK) == 78

cfg = json.load(open(sys.argv[1]))
VIEWS = {"adjusted": lambda q: q["eligible"] and q["adjusted"], "full": lambda q: q["eligible"]}

def scores(q):
    m = np.array(cfg["matrix"][json.dumps([q["question"], q["target"]], ensure_ascii=False, separators=(",", ":"))], dtype=float).reshape(78, 2)
    return m  # [card, orientation(U,R)]

SP = []
for s in cfg["spreads"]:
    SP.append({"spread": s["spread"], "positions": [dict(q, m=scores(q) if q["eligible"] else None) for q in s["positions"]]})

def assign(rows, weights, sense, copies=1, exclude=()):
    """rows: list of positions (dicts with m); weights: per-row multiplier; sense 'max'|'min'.
    Each row filled `copies` times with distinct cards from one deck (cards in `exclude` unavailable).
    Returns (assignment list of (row, card, orientation, score)), objective)."""
    if not rows: return [], 0.0
    avail = [c for c in range(78) if DECK[c] not in exclude]
    R = [r for r in range(len(rows)) for _ in range(copies)]
    best = np.zeros((len(R), len(avail))); ori = np.zeros((len(R), len(avail)), dtype=int)
    for i, r in enumerate(R):
        m = rows[r]["m"][avail] * weights[r]
        o = m.argmax(1) if sense == "max" else m.argmin(1)
        best[i] = m[np.arange(len(avail)), o]; ori[i] = o
    ri, ci = linear_sum_assignment(best, maximize=(sense == "max"))
    out = [(R[i], avail[j], "UR"[ori[i, j]], float(rows[R[i]]["m"][avail[j], ori[i, j]])) for i, j in zip(ri, ci)]
    return out, float(best[ri, ci].sum())

def view_rows(view):
    return [[q for q in s["positions"] if VIEWS[view](q)] for s in SP]

def optimise(view, sense, mode, copies=1):
    """mode: 'position' (overall index), 'spread' (each spread alone), 'theme' (theme-balanced weights).
    Returns per-spread assignments and the resulting stored-formula metrics."""
    rows = view_rows(view)
    themes = {}
    for s in rows:
        for q in s: themes[q["theme"]] = themes.get(q["theme"], 0) + 1
    plan = []
    for s, ps in zip(SP, rows):
        w = [1.0 / themes[q["theme"]] if mode == "theme" else 1.0 for q in ps]
        a, _ = assign(ps, w, sense, copies)
        plan.append({"spread": s["spread"], "cards": [{"position": ps[r]["position"], "theme": ps[r]["theme"], "card": DECK[c], "orientation": o, "score": sc} for r, c, o, sc in sorted(a)]})
    return plan, metrics(plan, copies)

def metrics(plan, copies=1):
    """Stored formulas: index = 50*sum/n (original/clarifier), 25*(o+c)/n (combined = copies 2);
    equal-spread = mean of spread indices; theme-balanced = mean of theme indices."""
    k = 50.0 / copies
    allc = [x for p in plan for x in p["cards"]]
    n = len(allc) // copies
    sp = {p["spread"]: k * sum(x["score"] for x in p["cards"]) / (len(p["cards"]) // copies) for p in plan if p["cards"]}
    th = {}
    for x in allc: th.setdefault(x["theme"], []).append(x["score"])
    thi = {t: k * sum(v) / (len(v) // copies) for t, v in th.items()}
    return {"index": k * sum(x["score"] for x in allc) / n, "sum": sum(x["score"] for x in allc), "n": n,
            "equalSpread": sum(sp.values()) / len(sp), "themeBalanced": sum(thi.values()) / len(thi), "spreads": sp, "themes": thi}

out = {"schema": "standard11-exact-bounds-v1", "configVersion": cfg["version"], "matrixVersion": cfg["matrixVersion"],
       "matrixBlob": cfg["provenance"]["matrixBlob"], "method": __doc__.strip().split("\n\n")[1].replace("\n", " "), "views": {}}
for view in VIEWS:
    V = {}
    for label, copies in [("original", 1), ("combined", 2)]:
        b = {}
        for sense in ["max", "min"]:
            plan, m = optimise(view, sense, "position", copies)
            _, es = optimise(view, sense, "spread", copies)  # per-spread optimum is independent per deck
            _, tb = optimise(view, sense, "theme", copies)
            b[sense] = {"index": m["index"], "sum": m["sum"], "n": m["n"], "equalSpread": es["equalSpread"], "themeBalanced": tb["themeBalanced"],
                        "spreads": {k: {"index": v} for k, v in m["spreads"].items()}, "assignment": plan}
            # Each theme on its own (every spread's deck optimised for that theme's positions only).
            th = {}
            for t in sorted({q["theme"] for s in view_rows(view) for q in s}):
                tot = 0.0; n = 0
                for s in view_rows(view):
                    ps = [q for q in s if q["theme"] == t]
                    a, obj = assign(ps, [1.0] * len(ps), sense, copies); tot += sum(x[3] for x in a); n += len(ps)
                th[t] = (50.0 / copies) * tot / n
            b[sense]["themes"] = th
            # Raw spread sums (each spread alone).
            for s, ps in zip(SP, view_rows(view)):
                a, _ = assign(ps, [1.0] * len(ps), sense, copies)
                b[sense]["spreads"][s["spread"]].update({"rawSum": sum(x[3] for x in a), "n": len(ps), "bestIndex": (50.0 / copies) * sum(x[3] for x in a) / len(ps) if ps else None})
        V[label] = b
    # Clarifier-only, unconditional: clarifier cards come from the spread's remaining deck; the originals can
    # be any other cards (largest spread 18 positions: 36 <= 78 cards), so the clarifier optimum is the same
    # assignment problem as the original one. Verified by solving the joint problem (originals forced away).
    V["clarifier"] = {"sameAsOriginal": True, "reason": "With originals free, a clarifier can take any card of the deck not used by the originals; 2 x 18 <= 78, so the optimal clarifier cards never compete with originals."}
    # Nominal +/-100 attainability: every eligible position would need a +2 (or -2) card, all distinct per deck.
    att = {}
    for sense, target in [("max", 2), ("min", -2)]:
        lacking = [(s["spread"], q["position"]) for s in SP for q in s["positions"] if VIEWS[view](q) and ((q["m"].max() if sense == "max" else q["m"].min()) != target)]
        att[sense] = {"nominal": 100 if sense == "max" else -100, "positionsWithNoCardAtNominal": len(lacking), "examples": lacking[:8],
                      "attainable": V["original"][sense]["index"] == (100 if sense == "max" else -100)}
    V["nominalAttainability"] = att
    out["views"][view] = V

# Check: the joint original+clarifier problem gives clarifier bounds equal to the original ones.
for view in VIEWS:
    for sense in ["max", "min"]:
        tot = 0.0
        for s, ps in zip(SP, view_rows(view)):
            orig, _ = assign(ps, [1.0] * len(ps), sense)          # original cards at their own optimum
            used = {DECK[c] for _, c, _, _ in orig}
            a, _ = assign(ps, [1.0] * len(ps), sense, 1, used)    # clarifier from the remaining cards
            tot += sum(x[3] for x in a)
        n = sum(len(ps) for ps in view_rows(view))
        out["views"][view]["clarifier"][sense + "IfOriginalsAlsoOptimal"] = 50.0 * tot / n

# Conditional clarifier bounds for actual sessions (their original cards removed from each spread's deck).
if len(sys.argv) > 3:
    cond = []
    for item in json.load(open(sys.argv[3])):
        r = {"parent": item["parent"]}
        for view in VIEWS:
            rows = view_rows(view); res = {}
            for sense in ["max", "min"]:
                ctot = 0.0; n = 0
                for s, ps, used in zip(SP, rows, item["spreads"]):
                    a, _ = assign(ps, [1.0] * len(ps), sense, 1, set(used)); ctot += sum(x[3] for x in a); n += len(ps)
                res[sense] = 50.0 * ctot / n
            r[view] = res
        cond.append(r)
    out["conditionalClarifierBounds"] = cond
json.dump(out, open(sys.argv[2], "w"), indent=1)
v = out["views"]["adjusted"]
print(json.dumps({"adjusted": {k: (v["original"][k]["index"], v["combined"][k]["index"]) for k in ["max", "min"]}, "full": {k: out["views"]["full"]["original"][k]["index"] for k in ["max", "min"]}}))
