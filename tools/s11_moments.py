"""Exact mean and standard deviation of the Standard 11 indices under the real draw rules (uniform random
distinct cards per spread deck, independent 50/50 orientation). No simulation: closed-form expectation
and covariance of draws without replacement. Clarifier slots are further distinct cards of the same deck,
so clarifier-only has exactly the same distribution as the original; combined = mean of the two.
usage: python3 s11_moments.py <config.json>"""
import json, sys
import numpy as np
cfg = json.load(open(sys.argv[1]))
out = {}
for view, keep in [("adjusted", lambda q: q["eligible"] and q["adjusted"]), ("full", lambda q: q["eligible"])]:
    res = {}
    for kind, slots in [("original", 1), ("combined", 2)]:
        n = sum(1 for s in cfg["spreads"] for q in s["positions"] if keep(q))
        k = 50.0 / slots / n   # index = k * sum over all slots
        mean = 0.0; var = 0.0
        for s in cfg["spreads"]:
            G = []; F2 = []
            for q in s["positions"]:
                if not keep(q): continue
                m = np.array(cfg["matrix"][json.dumps([q["question"], q["target"]], ensure_ascii=False, separators=(",", ":"))], float).reshape(78, 2)
                for _ in range(slots): G.append(m.mean(1)); F2.append((m ** 2).mean(1))
            G = np.array(G); F2 = np.array(F2); mu = G.mean(1)
            mean += mu.sum()
            var += (F2.mean(1) - mu ** 2).sum()                               # Var of each slot
            S = G.sum(1); P = G @ G.T                                          # pair terms, distinct cards
            cov = (np.outer(S, S) - P) / (78 * 77) - np.outer(mu, mu)
            np.fill_diagonal(cov, 0); var += cov.sum()
        res[kind] = {"mean": k * mean, "sd": k * np.sqrt(var)}
    res["clarifier"] = dict(res["original"])
    out[view] = res
print(json.dumps(out))
