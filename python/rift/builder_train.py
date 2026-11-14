"""The deck builder in training: plan/PLAN.md C7, its second stage C7b ("Builder in training").

The warm-started builder of C7a (`rift/builder.py`) builds registrations, and the PPO trainer deals them into a
share of its games, `env.deck_sampling.builder`: one seat of such a game holds a built deck, the other whatever the
trainer deals anyway (the pool mix, with its random legal decks), so a built deck always plays the field. Each
deck's games score it, and a PPO-style update teaches the builder from the scores. `DeckLearner` is all of that
but the dealing, which is Rust's (`rb_sim::deals::Built`, `VecEnv.set_built`); `rift.train` calls it.

**A deck's life.** `builder.decks` decks are dealt at a time. Each is built Legend first, the Legend drawn evenly
so that every Legend is explored, then the list by sampling the builder at temperature 1. Rust deals it to a game
with chance `share / decks`, to either seat. Once it has `builder.min_games` counted games it is no longer dealt,
it is scored, a fresh deck takes its place, and its games still in progress no longer count (`late_games`).

**Which games count.** Those the live network plays on both sides (`league.live_share` of the games), so that the
pilot is the same on both sides and the deck is what differs; a game against a snapshot or a fixed agent says how
the pilots compare as much as the decks. With `MatchEnv` a game is an episode, and its result the episode's: the
match's, once best-of-three runs.

**The score** is the deck's mean result minus the field's in the same seats: the field's is the mean result of each
seat in counted games with no built deck, fading at `builder.field_decay` a game, read as each of the deck's games
ends. It is about a half by symmetry, off it by the first player's edge, so a deck that does as well as the field
scores about 0.

**The update** (`learn`), once `builder.batch` decks are scored: each deck is one episode of build decisions with one
reward, its score. Every step's advantage is the score minus the value head's estimate at that step (the baseline),
normalized over the batch; PPO's clipped ratio of the builder's probability to the one recorded when the deck was
sampled; an entropy bonus; and a penalty on the KL from the warm start (a frozen copy of the builder as loaded), the
plan's guard that keeps it near real decks early. Optionally the warm start's own loss on the tournament lists
(`builder.bc`, train split only). Steps with one legal choice teach nothing and are left out. Its own Adam.

**Checkpoints** keep everything here (`state_dict`), and a deck as its choices and recorded log-probabilities: its
steps are built again from those by `rebuild_steps`, under the same Rust masks, so a resumed run trains on the same
states. `rift.train` keeps each game's built deck too (`VecEnv.built_slots`), and `restore` deals it again.

**Files** in the run's folder, `builder/`: `warm.pt`, a copy of `builder.init` (a resume needs nothing outside the
folder); `scored.jsonl`, a line per scored deck with its list; `best/`, the `builder.best` best decks so far as
DeckSpec JSON with a `builder` block, and `best.json`. Never under `decks/`: built decks never join the pool, the
exam or the held-out lists.
"""
import copy
import json
import os
import shutil
import time

import numpy as np
import torch
import torch.nn as nn

from . import builder as B
from .league import LIVE

FORMAT = "rift-deck-learner/1"
#: A row's log-ratio is capped here for the policy loss, as `ppo.LOG_RATIO_CAP`.
LOG_RATIO_CAP = 20.0
REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def resolve(path):
    """A path as given, or else from the repository's root: the cloud job runs from the root, a person from `python/`."""
    if path is None:
        return None
    if os.path.exists(path) or os.path.isabs(path):
        return path
    rooted = os.path.join(REPOSITORY, path)
    return rooted if os.path.exists(rooted) else path


class Deck:
    """One built registration: its choices as sampled, and what its games have said so far."""

    def __init__(self, id, legend, spec, choices, logps, update):
        self.id = int(id)
        self.legend = legend
        self.spec = spec
        self.text = json.dumps(spec)
        self.choices = [int(c) for c in choices]
        self.logps = [float(p) for p in logps]
        self.update = int(update)
        # Counted games (both sides the live network), the deck's results, the field's at the same seats, by seat.
        self.games = 0
        self.result = 0.0
        self.baseline = 0.0
        self.seats = [0, 0]
        # Games against a snapshot or a fixed agent: dealt, not counted.
        self.other = 0
        self.score = None
        # The states of its build, kept from sampling or rebuilt from `choices` (`rebuild_steps`); not saved.
        self.steps = None

    def row(self):
        return dict(id=self.id, legend=self.legend, spec=self.spec, choices=list(self.choices), logps=list(self.logps), update=self.update, games=self.games, result=self.result, baseline=self.baseline, seats=list(self.seats), other=self.other, score=self.score)

    @staticmethod
    def of(row):
        deck = Deck(row["id"], row["legend"], row["spec"], row["choices"], row["logps"], row["update"])
        deck.games, deck.result, deck.baseline = row["games"], row["result"], row["baseline"]
        deck.seats, deck.other, deck.score = list(row["seats"]), row["other"], row["score"]
        return deck

    def summary(self):
        """What `scored.jsonl` and `best/` say of it beside the list."""
        win = self.result / max(1, self.games)
        return dict(id=self.id, legend=self.legend, update=self.update, games=self.games, other_games=self.other, win_rate=win, field=self.baseline / max(1, self.games), score=self.score, log_prob=float(sum(self.logps)))


def rebuild_steps(cards, legend, choices, logps, sideboard):
    """The states of a build from its choices: what `Builder.sample` made, step for step, under the same Rust masks.
    Each state's `target` is the choice and its `logp` the recorded one."""
    space = cards.space(legend)
    build = B.Build(space, np.zeros(len(B.STYLE), dtype=np.float32), np.zeros(len(B.STYLE), dtype=np.float32), None)
    states = []
    at = iter(range(len(choices)))

    def take(state):
        k = next(at)
        state.target = int(choices[k])
        state.logp = float(logps[k])
        states.append(state)
        return state.target

    build.choose_champion(take(build.state(B.CHAMPION)))
    while True:
        mask = build.main_mask()
        if not mask.any():
            break
        build.add_main(take(build.state(B.MAIN, mask)))
    build.runes = space.rune_options[take(build.state(B.RUNES))]
    while build.battlefield_mask().any():
        build.battlefields.append(take(build.state(B.BATTLEFIELD)))
    if sideboard:
        while True:
            c = take(build.state(B.SIDE))
            if c == 0:
                break
            build.add_side(c - 1)
    if len(states) != len(choices):
        raise ValueError(f"a {legend} build of {len(choices)} choices rebuilt as {len(states)}")
    return states


class DeckLearner:
    """The builder, its decks and its learning, for one PPO run (`rift.train`). See the module's first paragraphs."""

    def __init__(self, cfg, run_dir, rb, device, log=print):
        self.cfg = cfg.builder
        self.device = device
        self.log = log
        # Sideboards only matter in best-of-three: elsewhere their steps would be noise to the update.
        self.sideboard = bool(cfg.env.match and cfg.env.bo3_share > 0)
        self.folder = os.path.join(run_dir, "builder")
        os.makedirs(self.folder, exist_ok=True)
        warm = os.path.join(self.folder, "warm.pt")
        if not os.path.exists(warm):
            source = resolve(self.cfg.init)
            if not source or not os.path.exists(source):
                raise SystemExit(f"builder.init: no deck builder at {self.cfg.init} (python -m rift.builder warmstart makes one)")
            shutil.copyfile(source, warm + ".tmp")
            os.replace(warm + ".tmp", warm)
        # Made without drawing on torch's generator, which is the play network's: building this changes nothing else.
        with torch.random.fork_rng(devices=[]):
            self.builder = B.load_builder(warm, rb, device)
            self.warm = copy.deepcopy(self.builder.net)
        self.builder.net.eval()
        self.warm.eval()
        for p in self.warm.parameters():
            p.requires_grad_(False)
        self.cards = self.builder.cards
        self.optimizer = torch.optim.Adam([p for p in self.builder.net.parameters() if p.requires_grad], lr=self.cfg.lr, eps=1e-5)
        self.rng = np.random.default_rng([cfg.seed, 23])
        self.legends = sorted(self.cards.legends)
        self.active = []
        self.scored = []
        self.next_id = 0
        # The field's results by seat in counted games with no built deck, fading: [results, games].
        self.field = [[0.0, 0.0], [0.0, 0.0]]
        self.best = []
        self.totals = dict(built=0, scored=0, updates=0, late_games=0)
        # Since the last `step`: games with a built deck that counted, and that did not.
        self.window = dict(counted=0, other=0)
        self.metrics = {}
        self._targets = None
        # Scores learnt from so far, for `builder.baseline: legend`: by Legend, and over all decks; [sum, decks].
        self.legend_scores = {}
        self.all_scores = [0.0, 0.0]
        log(f"deck builder: {self.cfg.init}, {self.builder.encoder_note}; {self.cfg.decks} decks at a time, scored after {self.cfg.min_games} games")

    # -- dealing -----------------------------------------------------------------------------------------------

    def start(self, update):
        """The first decks of a run, or of one the builder joins on resuming."""
        self.refill(update)
        self.write_best()

    def dealt(self):
        """The decks to deal now, for `env.set_built`: (id, DeckSpec JSON)."""
        return [(d.id, d.text) for d in self.active]

    def refill(self, update):
        """Build decks until `builder.decks` are dealt. Returns whether any was built."""
        need = self.cfg.decks - len(self.active)
        if need <= 0:
            return False
        legends = [self.legends[i] for i in self.rng.integers(len(self.legends), size=need).tolist()]
        # One sample call per Legend, its decks in the order drawn.
        wanted = {}
        for k, legend in enumerate(legends):
            wanted.setdefault(legend, []).append(k)
        made = [None] * need
        for legend, places in wanted.items():
            seed = int(self.rng.integers(2**31 - 1))
            for k, built in zip(places, self.builder.sample(legend, len(places), 1.0, seed, sideboard=self.sideboard)):
                if built.errors:
                    raise RuntimeError(f"a built {legend} deck is not legal: {built.errors}")
                made[k] = built
        for legend, built in zip(legends, made):
            spec = dict(built.spec)
            spec["name"] = f"Built {self.cards.name(legend)} {self.next_id}"
            deck = Deck(self.next_id, legend, spec, [s.target for s in built.steps], [s.logp for s in built.steps], update)
            deck.steps = built.steps
            self.next_id += 1
            self.totals["built"] += 1
            self.active.append(deck)
        return True

    # -- results -----------------------------------------------------------------------------------------------

    def record(self, built, assign, scores):
        """A finished game, or a `MatchEnv` episode: `built` each seat's built deck or -1, `assign` its controllers,
        `scores` what each seat scored. Not for a game an engine error ended."""
        ids = [int(i) for i in built]
        counted = int(assign[0]) == LIVE and int(assign[1]) == LIVE
        if max(ids) < 0:
            if counted:
                decay = self.cfg.field_decay
                for seat in (0, 1):
                    self.field[0][seat] = self.field[0][seat] * decay + float(scores[seat])
                    self.field[1][seat] = self.field[1][seat] * decay + 1.0
            return
        live = {d.id: d for d in self.active}
        for seat, deck_id in enumerate(ids):
            if deck_id < 0:
                continue
            deck = live.get(deck_id)
            if deck is None:
                self.totals["late_games"] += 1
                continue
            if not counted:
                deck.other += 1
                self.window["other"] += 1
                continue
            deck.games += 1
            deck.result += float(scores[seat])
            deck.baseline += self.field_rate(seat)
            deck.seats[seat] += 1
            self.window["counted"] += 1

    def field_rate(self, seat):
        """The field's mean result in this seat, with a prior of one half in two games."""
        return (self.field[0][seat] + 1.0) / (self.field[1][seat] + 2.0)

    # -- between updates ---------------------------------------------------------------------------------------

    def step(self, update):
        """Between updates: score the decks with enough games, learn from a batch of scores, build fresh decks.
        Returns whether the dealt decks changed. What it measured is in `metrics`, for the update's log line."""
        began = time.perf_counter()
        metrics = dict(builder_counted_games=self.window["counted"], builder_other_games=self.window["other"])
        self.window = dict(counted=0, other=0)
        done = [d for d in self.active if d.games >= self.cfg.min_games]
        if done:
            self.active = [d for d in self.active if d.games < self.cfg.min_games]
            for deck in done:
                self.score(deck, update)
            scores = [d.score for d in done]
            metrics.update(builder_scored=len(done), builder_score_mean=float(np.mean(scores)), builder_score_best=float(np.max(scores)))
            self.scored.extend(done)
            self.write_best()
        if len(self.scored) >= self.cfg.batch:
            metrics.update(self.learn(self.scored))
            self.scored = []
        changed = self.refill(update)
        metrics.update(builder_active=len(self.active), builder_waiting=len(self.scored), builder_scored_total=self.totals["scored"], builder_updates=self.totals["updates"], builder_late_games=self.totals["late_games"], builder_field_seat0=self.field_rate(0))
        # Its whole turn, between updates: what the builder costs the run.
        metrics["builder_seconds"] = time.perf_counter() - began
        self.metrics = metrics
        return changed

    def score(self, deck, update):
        deck.score = (deck.result - deck.baseline) / deck.games
        self.totals["scored"] += 1
        row = dict(deck.summary(), scored_at=update, spec=deck.spec)
        with open(os.path.join(self.folder, "scored.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
        self.best.append(row)
        self.best.sort(key=lambda r: (-r["score"], r["id"]))
        del self.best[self.cfg.best:]

    def write_best(self):
        """`best/`: the best decks so far as DeckSpec JSON, each with a `builder` block, and `best.json`."""
        folder = os.path.join(self.folder, "best")
        os.makedirs(folder, exist_ok=True)
        keep = set()
        for rank, row in enumerate(self.best, 1):
            name = f"{row['legend']}-{row['id']}.json"
            keep.add(name)
            spec = dict(row["spec"])
            spec["source"] = "rift.builder_train (plan C7b)"
            spec["builder"] = {k: v for k, v in row.items() if k != "spec"} | dict(rank=rank)
            with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
                json.dump(spec, f, indent=2, ensure_ascii=False)
                f.write("\n")
        for name in os.listdir(folder):
            if name.endswith(".json") and name not in keep:
                os.remove(os.path.join(folder, name))
        with open(os.path.join(self.folder, "best.json"), "w", encoding="utf-8") as f:
            json.dump([{k: v for k, v in row.items() if k != "spec"} for row in self.best], f, indent=2)
            f.write("\n")

    # -- learning ----------------------------------------------------------------------------------------------

    def steps_of(self, deck):
        if deck.steps is None:
            deck.steps = rebuild_steps(self.cards, deck.legend, deck.choices, deck.logps, self.sideboard)
        return deck.steps

    def legend_baseline(self, legend):
        """The mean score of this Legend's decks learnt from so far, drawn toward all decks' mean by
        `builder.legend_prior` decks; 0 before any."""
        overall = self.all_scores[0] / self.all_scores[1] if self.all_scores[1] else 0.0
        total, decks = self.legend_scores.get(legend, (0.0, 0.0))
        prior = self.cfg.legend_prior
        return (total + prior * overall) / (decks + prior) if decks + prior > 0 else overall

    def forward(self, net, states):
        return net(B.collate(states, self.device, self.builder.field_width))

    def bc_loss(self):
        """The warm start's loss on `builder.bc_lists` tournament lists of the train split, in fresh random orders."""
        if self._targets is None:
            self._targets = B.targets(self.cards, "train")
        picked = self.rng.choice(len(self._targets), size=min(self.cfg.bc_lists, len(self._targets)), replace=False)
        states = [s for i in picked.tolist() for s in B.teacher_states(self.cards, self._targets[i], self.rng, with_side=self.sideboard)]
        logp, _ = self.builder.step_log_probs(states)
        return -logp.mean()

    def terms(self, states, at, adv, old, ret):
        """The update's loss on the steps `at` (an index array) and its parts: PPO's clipped surrogate, the value
        head's squared error, the entropy and the KL from the warm start (nats a step), and the log-ratios."""
        cfg = self.cfg
        b = B.collate([states[i] for i in at.tolist()], self.device, self.builder.field_width)
        logits, value = self.builder.net(b)
        logp = torch.log_softmax(logits.float(), -1)
        mask = b["cand_mask"]
        chosen = logp.gather(1, b["target"].unsqueeze(1)).squeeze(1)
        legal = logp.masked_fill(~mask, 0.0)
        p = logp.exp()
        entropy = -(p * legal).sum(-1).mean()
        with torch.no_grad():
            warm = torch.log_softmax(self.warm(b)[0].float(), -1).masked_fill(~mask, 0.0)
        kl_warm = (p * (legal - warm)).sum(-1).mean()
        index = torch.from_numpy(np.asarray(at)).to(self.device)
        a = adv[index]
        log_ratio = (chosen - old[index]).clamp(max=LOG_RATIO_CAP)
        ratio = log_ratio.exp()
        policy = -torch.min(ratio * a, ratio.clamp(1 - cfg.clip, 1 + cfg.clip) * a).mean()
        value_loss = ((value.float() - ret[index]) ** 2).mean()
        loss = policy + cfg.value_weight * value_loss - cfg.entropy * entropy + cfg.kl * kl_warm
        return dict(loss=loss, policy=policy, value=value_loss, entropy=entropy, kl_warm=kl_warm, log_ratio=log_ratio)

    def learn(self, decks):
        """One PPO update over these scored decks. Returns what it measured."""
        cfg = self.cfg
        net = self.builder.net
        net.eval()
        states, old, ret = [], [], []
        for deck in decks:
            for state in self.steps_of(deck):
                if state.cand_mask.sum() > 1:
                    states.append(state)
                    old.append(state.logp)
                    ret.append(deck.score)
        n = len(states)
        out = dict(builder_trained_decks=len(decks), builder_trained_steps=n)
        if n == 0:
            return out
        device = self.device
        old = torch.tensor(old, dtype=torch.float32, device=device)
        ret = torch.tensor(ret, dtype=torch.float32, device=device)
        chunk = 512
        with torch.no_grad():
            values = torch.cat([self.forward(net, states[i:i + chunk])[1] for i in range(0, n, chunk)]).float()
        if cfg.baseline == "legend":
            # Against the decks of the same Legend learnt from before this batch (the field still scored each), so
            # a deck is credited for what its cards add, not for the Legend it was dealt.
            base = {d.id: self.legend_baseline(d.legend) for d in decks}
            per_step = torch.tensor([base[d.id] for d in decks for s in self.steps_of(d) if s.cand_mask.sum() > 1], dtype=torch.float32, device=device)
            adv = ret - per_step
            scores = np.array([d.score for d in decks])
            against = scores - np.array([base[d.id] for d in decks])
            out["builder_legend_explained"] = 1.0 - float(np.var(against)) / max(float(np.var(scores)), 1e-12) if len(decks) > 1 else float("nan")
        else:
            adv = ret - values
        for deck in decks:
            mine = self.legend_scores.setdefault(deck.legend, [0.0, 0.0])
            mine[0] += deck.score
            mine[1] += 1.0
            self.all_scores[0] += deck.score
            self.all_scores[1] += 1.0
        if cfg.normalize and n > 1:
            adv = (adv - adv.mean()) / (adv.std() + 1e-8)
        explained = 1.0 - float(torch.var(ret - values)) / max(float(torch.var(ret)), 1e-9) if n > 1 else float("nan")

        def whole_batch():
            """The loss on every step of the batch, without the warm start's own (it draws lists at random)."""
            with torch.no_grad():
                total = 0.0
                for i in range(0, n, chunk):
                    at = np.arange(i, min(n, i + chunk))
                    total += float(self.terms(states, at, adv, old, ret)["loss"]) * len(at)
                return total / n

        out["builder_loss_before"] = whole_batch()
        sums = dict(loss=0.0, policy=0.0, value=0.0, entropy=0.0, kl_warm=0.0, approx_kl=0.0, clip=0.0, bc=0.0, grad=0.0)
        passes = 0
        stopped = False
        for _ in range(cfg.epochs):
            if stopped:
                break
            order = self.rng.permutation(n)
            for part in np.array_split(order, min(cfg.minibatches, n)):
                t = self.terms(states, part, adv, old, ret)
                if cfg.target_kl is not None and passes:
                    # As Stable-Baselines3: once the policy is this far from the one that built the decks, by the
                    # minibatch about to be stepped on, the update stops there.
                    with torch.no_grad():
                        log_ratio = t["log_ratio"].double()
                        if float((torch.expm1(log_ratio) - log_ratio).mean()) > 1.5 * cfg.target_kl:
                            stopped = True
                            break
                loss = t["loss"]
                bc = None
                if cfg.bc > 0:
                    bc = self.bc_loss()
                    loss = loss + cfg.bc * bc
                self.optimizer.zero_grad()
                loss.backward()
                grad = nn.utils.clip_grad_norm_(net.parameters(), cfg.grad_clip)
                self.optimizer.step()
                with torch.no_grad():
                    log_ratio = t["log_ratio"].double()
                    sums["loss"] += float(loss)
                    sums["policy"] += float(t["policy"])
                    sums["value"] += float(t["value"])
                    sums["entropy"] += float(t["entropy"])
                    sums["kl_warm"] += float(t["kl_warm"])
                    sums["approx_kl"] += float((torch.expm1(log_ratio) - log_ratio).mean())
                    sums["clip"] += float(((log_ratio.exp() - 1).abs() > cfg.clip).double().mean())
                    sums["bc"] += float(bc) if bc is not None else 0.0
                    sums["grad"] += float(grad)
                passes += 1
        out["builder_loss_after"] = whole_batch()
        self.totals["updates"] += 1
        names = dict(loss="loss", policy="policy_loss", value="value_loss", entropy="entropy", kl_warm="kl_warm", approx_kl="approx_kl", clip="clip_fraction", grad="grad_norm", bc="bc_loss")
        for key, name in names.items():
            if key != "bc" or cfg.bc > 0:
                out[f"builder_{name}"] = sums[key] / passes
        # Nats a step above; the KL from the warm start also for a whole deck.
        out["builder_kl_warm_deck"] = out["builder_kl_warm"] * n / len(decks)
        out["builder_passes"] = passes
        out["builder_stopped_early"] = int(stopped)
        out["builder_explained_variance"] = explained
        out["builder_return_mean"] = float(ret.mean())
        return out

    # -- checkpoints -------------------------------------------------------------------------------------------

    def state_dict(self):
        """Everything, copied: the overlapped trainer keeps this as a window starts (`Trainer.play_window`)."""
        return dict(
            format=FORMAT,
            net={k: v.detach().cpu().clone() for k, v in self.builder.net.state_dict().items()},
            optimizer=copy.deepcopy(self.optimizer.state_dict()),
            rng=copy.deepcopy(self.rng.bit_generator.state),
            active=[d.row() for d in self.active],
            scored=[d.row() for d in self.scored],
            next_id=self.next_id,
            field=copy.deepcopy(self.field),
            best=copy.deepcopy(self.best),
            totals=dict(self.totals),
            window=dict(self.window),
            legend_scores=copy.deepcopy(self.legend_scores),
            all_scores=list(self.all_scores),
        )

    def load_state_dict(self, state):
        if state.get("format") != FORMAT:
            raise SystemExit(f"the checkpoint's deck builder is {state.get('format')}, not {FORMAT}")
        self.builder.net.load_state_dict(state["net"])
        self.optimizer.load_state_dict(copy.deepcopy(state["optimizer"]))
        self.rng.bit_generator.state = copy.deepcopy(state["rng"])
        self.active = [Deck.of(row) for row in state["active"]]
        self.scored = [Deck.of(row) for row in state["scored"]]
        self.next_id = state["next_id"]
        self.field = copy.deepcopy(state["field"])
        self.best = copy.deepcopy(state["best"])
        self.totals = dict(state["totals"])
        self.window = dict(state["window"])
        # A checkpoint from before `builder.baseline: legend` starts the Legends' means empty.
        self.legend_scores = copy.deepcopy(state.get("legend_scores", {}))
        self.all_scores = list(state.get("all_scores", [0.0, 0.0]))
        self.write_best()
