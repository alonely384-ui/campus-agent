"""Audit the frozen evaluation. Human decisions only apply to the exact reviewed run."""
import json
import hashlib
import csv
import statistics
import sys
from pathlib import Path

root=Path(__file__).parent/"evaluation"
work=Path(sys.argv[1])
raw=(work/"results.jsonl").read_bytes()
fixed=(work/"fixed.json").read_bytes()
rows={(x["i"],x["arm"]):x for x in map(json.loads,raw.decode().splitlines())}
cases={x["i"]:x for x in json.loads(fixed)}
digest=hashlib.sha256(raw+fixed).hexdigest()
print("sha256(results+fixed)",digest)
assert len(rows)==len(raw.splitlines())==160 and len(cases)==40
review=json.loads((root/"review.json").read_text("utf8"))
scored=digest==review["sha256"]
if not scored:
    print("Unreviewed responses. Reporting operational metrics only.")
writer=csv.writer(sys.stdout)
writer.writerow("arm pass answerable valid_refusal empty error answers supported literal_quotes quotes calls median_ms p95_ms tokens usage_seen".split())
for a in "ABCD":
    group=[rows[i,a] for i in range(1,41)]
    errors=[x["i"] for x in group if x.get("error")]
    empty=[x["i"] for x in group if not x.get("error") and not x["answer"].strip()]
    bad=set(review["miss"][a])
    refused=set(review["refusal"])
    calls=[c for x in group for c in x["calls"]]
    ms=sorted(x["ms"] for x in group)
    tokens=[c["usage"].get("total_tokens",c["usage"].get("totalTokenCount")) for c in calls if c.get("usage")]
    answers=support=quotes=literal=0
    for x in group:
        i=x["i"]
        pool={e["id"]:e for e in cases[i]["evidence"]}
        if x.get("answer"):
            answers+=1
            ok=True
            for s in x["sources"] or []:
                quotes+=1
                e=pool[s["id"]]
                match=e["source"]==s["source"] and e["page"]==s["page"] and bool(s["quote"]) and s["quote"] in e["text"]
                literal+=int(match)
                ok &= match
            support+=int(ok and bool(x["sources"]) and i not in bad and i not in review["unsupported"][a])
    if scored:
        assert set(errors)<=bad and set(empty)-refused<=bad
    writer.writerow([a,40-len(bad) if scored else "-",35-len(bad-refused) if scored else "-",len(refused-bad) if scored else "-",len(empty),len(errors),answers,support if scored and a!="A" else "-",literal,quotes,len(calls),statistics.median(ms),ms[37],sum(t for t in tokens if t),sum(t is not None for t in tokens)])
    print("errors",errors,"empty",empty)
