"""End-to-end conversation test against a running server.

Spaced out on purpose so it stays inside free-tier model quotas:
    python backend/tests/agent_e2e.py [base_url] [seconds_between_turns]
"""

import sys
import time
import uuid

import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
GAP = float(sys.argv[2]) if len(sys.argv) > 2 else 20

checks: list[tuple[str, bool]] = []


def say(session: str, text: str) -> dict:
    r = httpx.post(f"{BASE}/api/agent/message", json={"session_id": session, "text": text}, timeout=120).json()
    print(f"\nTEACHER: {text}\n  AGENT [{r.get('language')}]: {r.get('reply') or r.get('error')}")
    d = r.get("draft")
    if d:
        s = d["summary"]
        print(f"  draft: {d['type']} {({k: s[k] for k in s if k in ('class_name', 'date', 'absent_rolls', 'count', 'max_marks', 'issues', 'text')})}")
    if r.get("committed"):
        print(f"  saved: {r['committed']['type']}")
    time.sleep(GAP)
    return r


def check(name: str, ok: bool) -> None:
    checks.append((name, bool(ok)))


s1 = f"t-{uuid.uuid4().hex[:8]}"
r = say(s1, "Aaj 6B mein roll 4 aur 11 nahi aaye, baaki sab hai")
check("hinglish attendance -> draft with rolls 4, 11", r.get("draft") and r["draft"]["summary"]["absent_rolls"] == [4, 11])
r = say(s1, "nahi nahi, 11 aaya tha, roll 12 nahi aaya")
check("spoken correction -> new draft 4, 12", r.get("draft") and r["draft"]["summary"]["absent_rolls"] == [4, 12])
r = say(s1, "theek hai save kar do")
check("confirmation saves attendance", r.get("committed") and r["committed"]["type"] == "attendance")

s2 = f"t-{uuid.uuid4().hex[:8]}"
r = say(s2, "वर्ग 8A, रोल ५ आणि १२ गैरहजर")
check("marathi + devanagari digits", r.get("draft") and r["draft"]["summary"]["absent_rolls"] == [5, 12])
check("marathi reply", r.get("language") == "mr-IN")
r = say(s2, "नको, रद्द कर")
check("marathi cancel", r.get("cancelled") is True)

s3 = f"t-{uuid.uuid4().hex[:8]}"
r = say(s3, "Class 8A science unit test 4, out of 20. Roll 1 got 15, roll 2 got 25")
issues = (r.get("draft") or {}).get("summary", {}).get("issues", [])
check("marks over maximum left out", any(i["roll"] == 2 and i["reason"] == "over_max" for i in issues))
check("english reply", r.get("language") == "en-IN")

print("\n" + "\n".join(f"{'PASS' if ok else 'FAIL'}  {name}" for name, ok in checks))
sys.exit(0 if all(ok for _, ok in checks) else 1)
