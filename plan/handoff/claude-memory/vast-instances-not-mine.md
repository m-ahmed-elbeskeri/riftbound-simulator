---
name: vast-instances-not-mine
description: "Which vast.ai instances are mine; never destroy one I didn't rent"
metadata:
  node_type: memory
  type: feedback
  originSessionId: bc9c20fe-f737-4e26-995b-127d08427aa8
  modified: 2026-12-26T16:34:58.378Z
---

The user rents their own GPUs on the same vast.ai account. Never stop or destroy an instance I didn't rent.

- Not mine: 60279294, 60550611 (a running RTX 5090 in Vietnam, 171.235.173.155), 60989576.
- Mine, all destroyed with the user's OK and their deploy keys removed: 60343824 (run 4, stuck "Scheduling",
  2026-11-14); 60653987 (Taiwan, 40 KB/s internet, 2026-11-14); 60703879 (Oregon, deck finder run 1, 2026-11-15);
  60779969 (Hungary, deck finder run 2, 2026-11-16); 61086118 (the pilot check, 2026-11-17). Run 5 (2026-11-18 to
  19) pushed `cloud-results-5` and finished; on 2026-12-26 the user said they had closed "the last vast.ai thing"
  by hand. As of 2026-12-26 no rented machine of this work is known to be running.

**Why:** another instance on the account may be the user's own work in progress.

**How to apply:** before any stop or destroy, read the instance ID on the card and match it to the list above;
the destroy dialog names the ID, check it there too. A stopped vast.ai instance gives its GPU back, and it may
not start again ("Scheduling") while someone else rents that GPU. Related: [[cloud-teardown-not-on-watchers]].
