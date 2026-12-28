# Handoff: carrying on from another PC (2026-12-26)

Everything needed to carry on with this project from a fresh machine: how to set it up, where every piece of
work lives, where each part stands, what comes next, and the lessons learnt so far, so none of them has to be
learnt again. It was written on the old PC on 2026-12-26. The plan is `plan/PLAN.md`; `plan/STATUS.md` has the
full record, newest first within each phase. This file summarizes them and adds what lives outside the code.

**For Claude Code on the new PC:** read this file first, then `CLAUDE.md`, `plan/STATUS.md` (the phase you are
working on) and `engine/CLAUDE.md` before changing the engine. Install the memory (section 8) so the user's
preferences carry over. Memory files are snapshots: a fact about "this PC" in them means the old one.

## 1. Setting up the new PC

Windows, as the old PC was. On Linux, use `librb_py.so` where these steps say `rb_py.dll`; the rented machines'
`python/rift/cloud/setup.sh` is a working Linux recipe.

1. **Tools.** Git, GitHub CLI (`gh auth login`, the `m-ahmed-elbeskeri` account), Node 22 (npm 10), Rust 1.93
   through rustup with the MSVC build tools, Python 3.13. On an NVIDIA GPU, a current driver: an RTX 50-series
   card needs Torch built for CUDA 12.8 (`cu128`). The old PC ran torch 2.10.0+cu128 and numpy 2.2.5.
2. **Clone.** `gh repo clone m-ahmed-elbeskeri/riftbound-simulator`, then `cd riftbound-simulator`, then
   `git config user.email 131454742+m-ahmed-elbeskeri@users.noreply.github.com`: the repository is public, and
   every commit in it uses the account's no-reply address, never a personal one. A fresh clone does not carry the
   old PC's setting, and the global one is a personal address.
3. **Node.** `npm ci --legacy-peer-deps` at the root and again in `engine/`.
4. **Python.** `python -m venv .venv`, activate it, then
   `pip install torch --index-url https://download.pytorch.org/whl/cu128` (or plain `pip install torch` for CPU)
   and `pip install -r python/rift/cloud/requirements.txt` (torch, numpy, pyyaml, psutil, tensorboard).
5. **The Rust module.** `cd riftbound-rs` and `cargo build -p rb-py --profile fast` (fat LTO, about 8 minutes),
   which writes `riftbound-rs/target/fast/rb_py.dll`. Point `RB_PY_DLL` at it; every Python tool and test reads
   that variable or `--dll`. Rebuild it after any change to the cards or the Rust engine, or the networks warn
   that the card table changed.
6. **The data.** From the repository root:
   `gh release download handoff-2026-12-26 -p runs-data-2026-12-26.tar.gz`, then
   `tar -xzf runs-data-2026-12-26.tar.gz`. Windows' own `tar` reads it. Section 2 says what it holds.
7. **Check it.** `npm run typecheck`; `npx vitest run` in `engine/` and at the root; `cargo test --workspace` in
   `riftbound-rs/`; with `RB_PY_DLL` set, `python -m unittest rift.test_deck_finder rift.test_builder_fit` from
   `python/`. The Rust traces test skips until `port/traces` is recorded and the golden export is made
   (both are gitignored and come from one command each: `port/SIM.md`, "The traces"; `port/GOLDEN.md`).
8. **Claude memory.** `powershell -ExecutionPolicy Bypass -File plan\handoff\install-memory.ps1` (section 8).
9. **The play page.** `plan\handoff\play.cmd` serves it on http://localhost:5290 with the network bot and the
   coach, from runs 5, 4 and 1's networks. For the desktop app's preview pane, copy
   `plan/handoff/launch.json` to `.claude/launch.json`.

## 2. Where everything is

**The repository** is public on GitHub since 2026-12-26 (private before):
https://github.com/m-ahmed-elbeskeri/riftbound-simulator. Commits and tags are authored with the account's no-reply
address. The README carries Riot's fan-project notice. Anything committed or attached to a release is public, so
keep keys, tokens and personal details out of both. The tag `oracle-v1` is the TypeScript engine before the port.

| Branch | What it holds |
|---|---|
| `main` | All merged work: both engines, the Rust simulator, Python training, the deck finder, the bans, the builder fit |
| `viewer-play-ux` | The play page's work (the network coach with the mulligan, card art for every card, the deck finder's decks first in the post-ban list, deck labels, battlefield rule text, paced bot replay, end screen). Merged into main 2026-12-26 |
| `viewer-net-search` | Live-game search for the viewer's network bot, 3 commits, not merged: it conflicts with the play page's work in `python/rift/netplay.py`, `sim/viewer/menu.js` and `sim/viewer/netbot.test.ts`, and changes `rb-py`, so merging it means rebuilding `rb_py` and rerunning the netbot tests |
| `cloud-results`, `-2` to `-5` | Each rented PPO run's network (network alone, about 44 MB), training log, summary and final evaluations |
| `finder-results`, `finder-results-2` | The deck finder's two runs (`state.json`, reports, run 2's trained pilot `pilot-1.pt`) |
| `deck-search-4`, `pilot-check` | Run 4's deck searches; the pilot check's job files |
| `builder-fit-1` | The first builder fit (2026-12-28): `builder.pt` and `builder-fit.json`, for `runs/builder/finder/` |
| `a1-referee` | Old, merged into main |

**The data release** `handoff-2026-12-26` (public, like the repository) holds what git ignores but the work
needs, as `runs-data-2026-12-26.tar.gz` (241 MB, 1,175 files), unpacked at the repository root:

| Path | What | Used by |
|---|---|---|
| `runs/cloud-results-5/` | Run 5's network and results: **the best network so far** | play page, next training run, finder pilot |
| `runs/cloud-results-4/network.pt` | Run 4's network (the copy the play page used) | play page |
| `runs/cloud-results/` | Run 1's network and results | play page's second bot |
| `runs/finder-upload/` | `run4-560.pt` and `run3.pt`, the deck finder's pilots | `finder-job.sh` settings |
| `runs/finder-results/`, `runs/finder-results-2/` | The deck finder's two runs, as on their branches | `rift.builder_fit --runs` |
| `runs/builder/warm/builder.pt` | The learning deck builder's warm start (C7a) | `rift.builder_fit --init`, PPO's builder |
| `runs/human/games.jsonl` | Expert games | a root vitest test (it fails without this file) |
| `runs/metagame/` | The matchup matrices and Nash results (C5, the bans' rankings) | `rift.metagame`, `rift.bans` |
| `runs/pilot-check/` | The pilot check's results | `decks/focus-2026-11-17/` |
| about 650 small files under `runs/` | Every run's reports, notes, settings and job scripts (`*.md`, `*.json`, `*.txt`, `*.yaml`, `*.sh`, `*.cmd` under 2 MB) | the record behind STATUS |

**Left on the old PC** (old, regenerable or too big to be worth moving): `runs/ppo` (1.9 GB of local
checkpoints and smoke runs), `runs/bc` and `runs/bc-before-chain-2026-11-01` (1.4 GB of behaviour-cloning shards),
the big files of `runs/match`, `runs/cloud3`, `runs/exit-v9`, `runs/loop-*`, `riftbound-rs/target-shared` (6.3 GB of
builds), `port/golden/*.jsonl` and `port/traces` (one command each), and Claude's session transcripts (about
600 MB; this file and the memory carry what they learnt). To take everything anyway, copy the old PC's whole
`runs` folder (5 GB) across by hand.

**Rented machines:** none of this work's machines is running (2026-12-26). Every run pushed its results before
its machine went. Instances 60279294, 60550611 and 60989576 on the vast.ai account are the user's own and are
never to be touched.

## 3. Where the work stands (2026-12-28)

**Phase A, the Rust engine: done.** A port of the TypeScript engine (`engine/`, the oracle, which porting never
edits) to `riftbound-rs/`, matched move by move: the golden export (4,103 scenarios), 30 traced games and
3,223 states with zero mismatches, plus the recorded `rb-sim` fixtures. Every card is data (`port/cards.json`).
About 23.5 games a second on `--profile fast` (measured 2026-10-31). `rb-py` gives Python `VecEnv` and `MatchEnv`.

**Phase B, the play AI: five rented runs of PPO with a league, each from the last.** A deck-conditioned
transformer (`python/rift/`) on the Rust simulator, with match decisions (battlefield, turn order, sideboarding,
B8) and a deck builder dealing some of the decks. Each run took about a day on a rented RTX 5090 (vast.ai).

| Run | Dates | What it added | Result |
|---|---|---|---|
| 1 | 2026-11-07 to 08 | PPO from the warm start | beats `benchmark-v9` on every deck set |
| 2 | 2026-11-09 to 10 | random decks, overlap | `cloud-results-2` |
| 3 | 2026-11-10 to 11 | match head, builder in training | a little stronger than run 2 (0.54) |
| 4 | 2026-11-12 to 14 | turn order, the builder's signal, the score penalty, a faster learner | the network behind the bans' matrices and the finder's runs |
| 5 | 2026-11-18 to 19 | the pilot check's focus decks in 15% of episodes | against `benchmark`: proper 0.943, exam 0.782, held-out 0.950; against run 4's network 0.542 on proper, level elsewhere. It plays the focus decks 8 to 19 points better than run 4 above the control (measured 2026-12-28). **The best network** |

Not done in phase B: play-time search at scale (B6 is built in Rust, `viewer-net-search` has it in the viewer),
and B7 (best-of-three series against strong humans).

**Phase C, the deck AI.**
- **The 2026-11-23 bans** (Riven, Broken Blade; Zhonya's Hourglass; Stellacorn Herder; Nocturne, Horrifying; Rhasa
  the Sunderer; Brynhir Thundersong; Dazzling Aurora; Baited Hook; Emperor's Dais; Star Spring) are in force in
  both engines since 2026-11-15 (22 names in `BANNED_CARDS`). Every built-in, proper, exam and evolved deck was
  repaired by `rift.bans`' rule (the deck's sideboard first, then what the Legend's tournament players use most).
  The 81 banned tournament lists stay as played and are in the pool as clearly labelled repaired stand-ins.
- **The events under the bans** are in the pool (2026-12-26): Runes & Rift Open 26, the Budapest and Manila
  Showdowns, the $9K Anniversary Tournament and the Qingdao Regional, 39 field lists. Irelia, Azir, Fiora and
  Lillia lead; Riven, a third of the field before, has one. `decks/postban-2026-12-26/` is the field from them
  (`rift.bans --since 2026-11-14`, one deck per Legend, weighted by the real lists), the play page's post-ban list
  and the jobs' default field. Its matrix with run 5 piloting (`ranking.json`): Kai'Sa 75%, Fiora 73%, Vex 69% on
  top; Lillia last at 20% though she has four top 8s, Diana 33%, Irelia 48%. The network underplays them, most
  likely: they are run 6's focus list.
- **The deck finder (C11, `python -m rift.deck_finder`, `python/rift/README.md`)** ran twice on the 25 Legends of
  the post-ban field. Run 2's check, by the worse of two networks, best of three: Vex found 68.0%, Lillia found
  66.2%, Vex's list 65.0%, Kai'Sa found 64.2%. Only Akali's found deck beats her tournament list under both
  networks (+10.0, +15.8); Vex's and Lillia's lead but by less than two standard errors. The held-out check (33
  Legends the search never played) keeps the same order, so the search does not overfit its field. Decks built
  from scratch trail every tuned list. The finder's PPO training turns gained nothing. One deck per Legend is in
  `decks/found-2026-11-16/`.
- **Against Kai'Sa** (200 matches a pairing): found Lillia (`decks/found-2026-11-15/found-bashful-bloom-6d558a8e57e797e0.json`)
  wins 81.5 to 85.5%, Lillia's list 74 to 75%, Fiora 59 to 65%, Volibear about 60%, Vex 50 to 62%.
  **For a tournament under the bans the evidence points to Lillia (the found list) or Vex**, with Akali's found
  deck the one clear improvement over a real list.
- **The learning deck builder (C7).** It was warm-started on the tournament lists (C7a). Trained inside PPO (C7b)
  it never trended up: about 360 decks a run, each on 64 noisy games. So as of 2026-11-17 it learns from the
  finder's measured decks (`rift.builder_fit`) and proposes half of each meta island's decks (`deck_finder
  --builder`). **First fit done 2026-12-28** on the two finder runs: held-out finder bests 23.4 nats a deck likelier,
  all samples legal; the builder is on the `builder-fit-1` branch. Not yet used in a finder run.
- **The pilot check (C3, `rift.pilot_check`).** Fine-tuning on a deck for 30 updates showed which decks the
  network plays below their strength: Ezreal 36.0% to 48.2%, Kha'Zix 64.0% to 71.2%, Rengar 63.5% to 68.2% (the
  control, found Vex, 81.2% to 83.8%). Those became run 5's focus list (`decks/focus-2026-11-17/`).
- C5's metagame tools (matrix, Nash mix, best response, Bo3 tournament) are in `python/rift/metagame.py`. C10's
  builder page is `/builder` in the viewer.

**The play page** (`sim/viewer/`). You pick a deck and the machine's. The network bot plays,
and the coach shows what the network would play from your seat, with its probabilities and win estimate, at the
mulligan too. The post-ban list puts the finder's decks first. Battlefields are random as in a single game
(Duel, R487.5) unless you pick one, which plays it as a match (R488.5, both choose).

## 4. Next steps, in order

1. **Training run 6** from run 5's network on a rented GPU (the user's money: ask first).
   `python/rift/configs/cloud-run6.yaml` is ready (section 5): the pool with the post-ban events, and the focus list
   `decks/focus-2026-12-28/` (Lillia, Diana, Irelia). Optionally first the pilot check with run 5 as the base on the
   same machine, to measure that list instead of guessing it (its README has the settings; about 80 minutes a
   deck, five decks).
2. **More events under the bans** as they are published: the North America Regional (2026-12-11 to 13) and anything
   after, read only from sites whose robots.txt allows it (`decks/tournament/README.md` says how; Runes & Rift had
   nothing from Las Vegas on 2026-12-26). Then `rb-deck-pool`, `rift.bans --since 2026-11-14` into a new folder,
   its matrix and `rift.bans rank`, and point the play page's `POSTBAN` at it.
3. **Deck finder run 3** on a rented GPU (the user's money: ask first). Use the fitted builder in the loop
   (`BUILDER=runs/builder/finder/builder.pt` from the `builder-fit-1` branch, `FIT_RUNS`), no PPO turns
   (`TRAIN_UPDATES=0`), run 5's or run 6's network as the pilot, `decks/postban-2026-12-26` as the field, and the
   held-out check. The settings pattern is in `python/rift/cloud/finder-job.sh`'s header.
4. **The playbook** (`sim/playtest/playbook/*.md`) still gives advice about banned cards (Rhasa, Zhonya's, Star
   Spring, Emperor's Dais and others); rewrite those lines.
5. Scratch islands that start from better than random decks.
6. **Play-time search (B6), and only then `viewer-net-search`.** Do not merge that branch yet. Against a trained
   network search has not paid: `sims=256,worlds=16` scored 0.469 (0.408, 0.530) against run 3's network alone
   over 32 pairs (it gained up to 0.625 against the weak warm start), and it costs about 1.5 s a decision on a
   GPU. The branch is also seven weeks behind main (three conflicts, an `rb-py` change). First measure search
   against run 5's network alone with more simulations (1,024 was never tried on a trained network) or a better
   value estimate. If that shows a clear gain, merge the branch and offer it as the play page's strongest bot.

**The user decides:** spending money (renting GPUs), pushing, and any change to the TypeScript engine's behaviour
(oracle fixes).

## 5. Continuing training (run 6)

Run 6 picks up where run 5 stopped: `python/rift/configs/cloud-run6.yaml` is run 5's settings with
`init_from: runs/cloud-results-5/network.pt`, run 5's network from the data release (or the `cloud-results-5`
branch). Run 5's full checkpoint (optimizer state, league) went with its machine, so this is a new run from the
network, as every run since the second has been (`port/CLOUD.md`, "Starting from a trained network"). What differs
from run 5 (its header): the pool now holds the post-ban events, and the focus list is `decks/focus-2026-12-28/`
(Lillia, Diana, Irelia), the decks the post-ban matrix says run 5 plays worst for how they place. To measure that
list rather than guess it, run `python/rift/cloud/pilot-job.sh` first on the same machine (the list's README has
the settings, `PUSH_BRANCH=pilot-check-2`), write the list with `rift.focus`, then start the pipeline.

**On a rented GPU, as runs 1 to 5 ran** (the user rents and pays; `port/CLOUD.md` has every step):
1. Rent an RTX 5090 on vast.ai (PyTorch image, CUDA 12.8 or later, about 64 threads and 64 GB RAM). Test its
   download speed from GitHub first.
2. On the machine, under `/workspace`: `git clone https://github.com/m-ahmed-elbeskeri/riftbound-simulator.git`
   (public now: the clone needs no key), then from the repository root
   `mkdir -p runs/cloud-results-5 runs/home runs/cloud-job`,
   `git show origin/cloud-results-5:network.pt > runs/cloud-results-5/network.pt` and
   `cp runs/cloud-results-5/network.pt runs/home/best.pt` (what the final evaluation compares with).
3. `runs/cloud-job/settings.sh`:
   ```bash
   RUN=run6
   HOURS=24
   CONFIG=python/rift/configs/cloud-run6.yaml
   WARM_START=0
   PUSH_REMOTE=git@github.com:m-ahmed-elbeskeri/riftbound-simulator.git
   PUSH_BRANCH=cloud-results-6
   PUSH_EMAIL=131454742+m-ahmed-elbeskeri@users.noreply.github.com
   STOP_COMMAND='. /etc/environment; vastai stop instance "$CONTAINER_ID" --api-key "$CONTAINER_API_KEY"'
   ```
   The config's `env.threads` (60) is for a 64-thread machine. On another, copy it with `nproc` less four, as
   run 4 did.
4. `tmux new -d -s job 'bash python/rift/cloud/pipeline.sh'`, and the same command in the provider's on-start
   script. The job makes its own deploy key and prints the public half in `runs/cloud-job/log.txt`. Add it from
   the PC with `gh repo deploy-key add <file> --allow-write --title "run 6"`, or pushes fail (training goes on).
5. It pushes `cloud-results-6` every two hours and at the end, then stops the machine. Once the results are
   home, destroy the machine and remove its deploy key. Write the run up in `plan/STATUS.md` (Phase B) from its
   `summary.md` and `final-vs-home.json` (run 6 against run 5).

**On the new PC itself**, if it has a strong NVIDIA GPU: from the repository root, with `PYTHONPATH=python` and
`RB_PY_DLL` set (section 1),
`python -m rift.train --config python/rift/configs/cloud-run6.yaml --run run6 --set env.games=2048 --set env.threads=<cores less two>`.
`--resume` carries on after a stop. Run 5's size (8,192 games at once on 60 threads) needed about 64 GB of RAM;
scale `env.games` to the machine and watch the log's `ram` and `gpu` figures. The old PC (a laptop RTX 3050 Ti,
7.7 GB of RAM) was too small for anything but smoke runs. The results land in `runs/ppo/run6/`; `rift.evaluate`
compares a checkpoint with run 5's network.

## 6. How the user wants the work done

- Go milestone to milestone without asking for a go-ahead each time. Stop only for pushes, money and oracle
  fixes; confirm destroys and purchases.
- Playing strength first, speed later. Report the slowdown. Never promise "unbeatable": state what it beat, on
  which decks, with intervals. The target is stronger than the best human players.
- Promotion is per directed matchup: no matchup below the champion's own rate, one above it by the margin.
  Never an overall win rate.
- Games against the bot use only the proper decks: `yi`, `vex`, `kennen` and `irelia`, 3 games per deck.
- Keep training the learning deck builder. When a learning part stalls, fix its training signal; never propose
  dropping it.
- Difficulty tiers each beat the one below 95%+; close a gap by upgrading the stronger tier, never by nerfing.
- No em dashes or arrows in UI text.
- AI match players learn through the playbook; merge its inbox after every round (CLAUDE.md).
- Never use Riot's API. Read tournament lists only from sites whose robots.txt allows it (Runes & Rift, Piltover
  Archive's allowed pages); riftdecks.com, riftbound.gg and riftmana.com disallow Anthropic's agents. Reject
  non-essential cookies.
- Commits end with Claude's `Co-Authored-By` line; the author is the GitHub no-reply address.

## 7. Lessons, so they need not be learnt again

**Rented machines (vast.ai).**
- Session restarts kill local watchers. A job must push its own results to GitHub and stop its own machine
  (`STOP_COMMAND='. /etc/environment; vastai stop instance "$CONTAINER_ID" --api-key "$CONTAINER_API_KEY"'`).
  After any restart, check every rented machine before anything else. One finished machine once sat idle 7.5
  hours.
- A stopped machine still bills its disk, so destroy it once results are home. It may also never start again
  ("Scheduling") when someone else takes its GPU.
- Test a new rental's download speed first (GitHub, static.rust-lang.org): one Taiwan host had 40 KB/s. Uploads
  from the old PC crawled, so let the machine clone with its own deploy key (`gh repo deploy-key add --allow-write`,
  removed afterwards) and take networks with `git show origin/cloud-results-N:network.pt`.
- The template's boot runs `pipeline.sh`. A job's `runs/cloud-job/settings.sh` turns that into a resume of the
  job. `touch runs/cloud-job/no-stop` before killing a job by hand, or it stops the machine.
- Push everything a job makes: the first finder run lost its trained network, and both finder runs lost every
  deck's scores (`scores.jsonl`, fixed). Check `date -u` against the expected end: run 4 stopped silently when
  the credit ran out.
- The Chrome extension often loses the vast.ai sign-in: ask the user to sign in inside the extension's own tab.
- A trainer stall was a move list blowing up (Bellows Breath on an 85-unit board: 202,681 candidates). Both
  engines now cap a play's variants (`PLAY_VARIANT_CAP`, 256), and `rift.stall_hunt` finds such positions.

**The code.**
- The TypeScript engine is the oracle. A rules change goes in both engines with tests, and the fixtures are
  re-recorded (`port/SIM.md` lists the commands). After a card change run `npx tsx sim/cli/export-cards.ts` and
  `npx tsx sim/cli/gen-rust-types.ts` (`sim/port-data.test.ts` fails until they are current), the soak, and the
  coverage test (every ability needs a test that fires it).
- `validate_deck_json` needs a deck's `name`.
- Python tests that play games skip without `RB_PY_DLL`. The root vitest's expert-games test needs
  `runs/human/games.jsonl`, which only exists where the data bundle was unpacked.
- Parallel agents get their own worktree, their own Cargo profile in a shared `CARGO_TARGET_DIR`, and
  `npm ci --legacy-peer-deps` (never a junctioned `node_modules`: `git worktree remove --force` deletes through
  the junction). The old PC had 7.7 GB of RAM, hence `CARGO_BUILD_JOBS=4`.
- On Windows, Python's text-mode writes turn LF files into CRLF. Write in binary or with `newline=""`, and check
  `git diff --stat`. sed and heredocs can mangle regexes holding `\r`: put such edits in a script file.
- The viewer server dies when the desktop app restarts; start it again with `play.cmd`.

**Results worth not rediscovering.**
- Going first is better (a copy that always went first won 0.578 against the network's own choices), yet run 4
  learnt to go second for a while; turn order is now nearly deterministic.
- Matrices on 64 matches mislead: Rumble against Kai'Sa was 61% on 64 and 36 to 48% on 200. Use 200 or more.
- Decks repaired by rule are weak, and the finder gains most on them. Decks from scratch do not reach a tuned
  list in 16 generations.
- PPO training turns between finder epochs gained nothing (held-out greedy 0.975 before, 0.955 after).
- No Yasuo list beats the Yi deck (59 LLM games, about 12%). Don't resume unless asked.
- Rulings settled here: Show Off (R832.1.c) may pick a friendly game object on the board, gear at a battlefield
  included. Battlefields are random in a Duel (R487.5) and chosen by each player in a Match (R488.5).
- Card data quirks (the official gallery's `__NEXT_DATA__`, Piltover Archive's corrections, the errata) are in
  `engine/reference/CARD-DATA-SOURCE.md` and the memory file `radiance-set-goal.md`.

## 8. The Claude memory

`plan/handoff/claude-memory/` is a copy, made on 2026-12-26, of Claude Code's memory for this project: the
user's preferences, the goals as they were set, and the lessons above in their original form. `MEMORY.md` is its
index. Claude Code keys a project's memory by its folder path, so a clone elsewhere starts with none. Run
`plan\handoff\install-memory.ps1` from the repository root once. It copies the files into
`%USERPROFILE%\.claude\projects\<key>\memory\`, where the key is the clone's full path with every character other
than a letter or digit turned into `-` (for example `C--Users-A-Downloads-riftbound-simulator`). Files already
there are kept unless it is given `-Force`. Memory written later lives on the new PC; this copy is not kept up to
date.
