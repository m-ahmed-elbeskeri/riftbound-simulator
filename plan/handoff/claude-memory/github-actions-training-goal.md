---
name: github-actions-training-goal
description: "Bot training on GitHub Actions; repo pushed private 2026-11-04 with the no-reply email, train.yml is manual only"
metadata:
  node_type: memory
  type: project
  originSessionId: dbcb91d3-5c06-4733-8f30-ce39d22bbc4c
  modified: 2026-11-04T00:57:34.488Z
---

User, 2026-10-13: "after added want to train on github actions essentially idk generating decks with random legend and random cards? then idk whats the promotion thing".

**Built 2026-10-14 (local only, nothing pushed):** `.github/workflows/train.yml` (one generation per run: sharded self-play, CPU training, sharded arena, gate, commit to `models/ci`, optional chaining), steps in `sim/cli/ci.ts`, the gate shared with local training in `sim/gate.ts`, fixed exam decks in `decks/exam` (`npm run exam-decks`), the line started in `models/ci`. `exit.ts` also takes `--decks random` and `--arena-decks`. The game's `models/current` changes only with the workflow's publish option.

**Gate for random decks (my design, not objected to):** self-play on fresh random decks; promotion measured on the fixed exam decks with the unchanged per-matchup rule ([[training-gate-per-matchup]]).

**Waiting on the user:**
- Public or private repo. The project is not a git repo; `gh` is logged in as `m-ahmed-elbeskeri`. Public: free unlimited minutes, but publishes Riot card text and rules files (CARD-DATA-SOURCE.md says not for redistribution; the upstream engine nwc232/RiftboundPlayer is public, MIT). Private: about 2,000 free minutes a month on 2-core runners, against my estimate of about 400 runner-minutes per generation.
- `.gitignore` ignores `runs/`, which also holds project docs (`runs/card-todo/`, `runs/meta/`); decide what to include when creating the repo.

**2026-10-31:** user said "public is good" and "i guess we shall rent a gpu". Audit found no secrets in files or history, but every commit carries their Gmail address and the repo holds Riot card text and rules under a "not redistribution" notice, so I asked them to confirm before the first push; they chose "Private for now". Create the repo private and push only once no agent worktree is in flight, after rewriting the author email to the GitHub no-reply address (I told them I would). Making it public later is their call. Renting: they create the account and pay; I prepare the setup.

**2026-11-04: pushed.** Private repo https://github.com/m-ahmed-elbeskeri/riftbound-simulator (`origin`), branches `main` and `a1-referee`, tag `oracle-v1`. All 214 commits rewritten to `131454742+m-ahmed-elbeskeri@users.noreply.github.com`, and local `user.email` set to it. `train.yml` is manual only (its cron is commented out), so nothing ran. The other session's `claude/intelligent-wescoff-789987` branch was fully merged and left on the old hashes.

**2026-12-26: made public** at the user's request ("make repo public"), after a scan of every pushed ref found no keys, tokens or personal email; the annotated tag oracle-v1 still had the Gmail tagger and was recreated with the no-reply address. A fresh clone needs `git config user.email` set to the no-reply address (the global one is personal).

**How to apply:** the repo is public, so nothing secret or personal goes in a commit or a release; Actions minutes on a private repo are limited, so ask before dispatching `train.yml`. I flagged that the strict gate rarely promotes by noise alone; a per-matchup slack is the fix if it never promotes, but only with the user's agreement.
