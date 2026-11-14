"""PPO self-play with a league (plan/PLAN.md B5):

    python -m rift.train --config rift/configs/local.yaml --run mine --dll <target dir>/<profile>/rb_py.dll
    python -m rift.train --config rift/configs/local.yaml --run mine --dll ... --resume

Run from `python/`. Everything goes under `runs/ppo/<run>/`: `latest.pt`, kept checkpoints,
`snapshots/`, `log.jsonl`, and TensorBoard's `tb/`. Stops on its own at `run.updates` or
`run.max_minutes`, when free RAM runs out, or on Ctrl-C, checkpointing first. See
`README.md`.
"""
import argparse
import faulthandler
import hashlib
import json
import math
import os
import re
import signal
import sys
import threading
import time

import numpy as np
import psutil
import torch

from . import ppo as ppo_module
from .checkpoint import atomic_save, check_identity, identity, load_file, load_network
from .config import draw_value, entropy_at, load, lr_at, match_entropy_at
from .env import load_rb_py, resolve_decks
from .evaluate import net_config, play_match_pairs, play_pairs, summarize, summarize_match
from .exploit import entry_name
from .league import LIVE, League, NetworkOpponent, RustAgent, context, make_fixed, play_network, state_copy
from .net import RiftNet
from .rollout import DROPPED, Rollout

MB = 1024 * 1024
REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
#: RNG streams, one per purpose, so that a new use of one leaves the others alone.
STREAMS = ["act", "opponent", "league", "batches", "names"]
#: The streams the playing side draws from. Under `ppo.overlap` it runs a window ahead of the learner.
PLAYING_STREAMS = ["act", "opponent", "league", "names"]
#: Instead of an opponent's id: a game with one legal move.
FORCED = -1
#: `ppo.overlap_clip: proximal`: the most a row's advantage is scaled by its importance weight. One update apart the
#: weights are near 1; this only bounds the rare row the last update moved far.
PROXIMAL_WEIGHT_CAP = 2.0
#: Where a Linux container's memory counters are (cgroup v2). `psutil.virtual_memory()` reads /proc/meminfo, the
#: whole host's in a container: on the second rented run `ram_free_mb` said about 400 GB were free under a 171 GB
#: limit, so it cannot show how close the container is to its limit, nor can `run.ram_stop_mb` act on it.
CGROUP = "/sys/fs/cgroup"


def peak_rss_mb(memory):
    """The process's largest resident memory so far, from `psutil.Process().memory_info()`: Windows' peak working
    set, or Linux's `ru_maxrss` (in KB there). None where neither is known."""
    if hasattr(memory, "peak_wset"):
        return memory.peak_wset / MB
    try:
        import resource
    except ImportError:
        return None
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024 / MB


def container_memory(root=CGROUP):
    """The container's memory now and its peak (`memory.current`, `memory.peak`), what its limit is counted
    against, page cache included: `cgroup_mb` and `cgroup_peak_mb`, those it could read."""
    out = {}
    for key, name in (("cgroup_mb", "memory.current"), ("cgroup_peak_mb", "memory.peak")):
        try:
            with open(os.path.join(root, name), encoding="ascii") as f:
                out[key] = int(f.read()) / MB
        except (OSError, ValueError):
            continue
    return out


def without_builder_share(section):
    """A config section as a resume compares it: `env` without `deck_sampling.builder`, which may change between a
    checkpoint and its resume (it starts the deck builder, or grows its share, plan C7b), since every game in progress
    is dealt again with the built deck it had (`restore`'s `built`). A checkpoint from before it has none."""
    if not isinstance(section, dict) or not isinstance(section.get("deck_sampling"), dict):
        return section
    sampling = {k: v for k, v in section["deck_sampling"].items() if k != "builder"}
    return dict(section, deck_sampling=sampling)


class Log:
    """One JSON line per record and the same numbers in TensorBoard."""

    def __init__(self, run_dir, tensorboard=True):
        self.file = open(os.path.join(run_dir, "log.jsonl"), "a", encoding="utf-8")
        self.writer = None
        # The overlapped actor logs engine errors from its own thread.
        self.lock = threading.Lock()
        if tensorboard:
            from torch.utils.tensorboard import SummaryWriter

            self.writer = SummaryWriter(os.path.join(run_dir, "tb"), flush_secs=30)

    def record(self, kind, step, values):
        # NaN (nothing to measure this time) is not JSON.
        values = {k: None if isinstance(v, float) and math.isnan(v) else v for k, v in values.items()}
        with self.lock:
            self.file.write(json.dumps(dict(type=kind, update=step, time=round(time.time(), 1), **values)) + "\n")
            self.file.flush()
            if self.writer is not None:
                for key, value in values.items():
                    if isinstance(value, (int, float)) and not isinstance(value, bool):
                        self.writer.add_scalar(f"{kind}/{key}", value, step)

    def close(self):
        self.file.close()
        if self.writer is not None:
            self.writer.close()


class Trainer:
    def __init__(self, cfg, run_dir, dll=None, tensorboard=True, quiet=False):
        self.cfg = cfg
        self.run_dir = run_dir
        self.quiet = quiet
        os.makedirs(os.path.join(run_dir, "snapshots"), exist_ok=True)
        self.rb_py = load_rb_py(dll)
        self.schema, self.table = self.rb_py.obs_schema(), self.rb_py.card_table()
        self.identity = identity(self.schema, self.table)
        self.device = cfg.device
        if cfg.deterministic:
            if cfg.device != "cpu":
                raise ValueError("deterministic runs are on the CPU")
            torch.use_deterministic_algorithms(True)
        torch.set_num_threads(1 if cfg.deterministic else cfg.torch_threads)
        torch.manual_seed(cfg.seed)
        self.amp = cfg.ppo.amp and self.device == "cuda"
        self.net_cfg = net_config(cfg)
        self.net = self.new_network()
        self.optimizer = torch.optim.Adam(self.net.parameters(), lr=cfg.ppo.lr, eps=cfg.ppo.adam_eps)
        self.scaler = torch.amp.GradScaler("cuda", enabled=self.amp)
        self.rngs = {name: np.random.default_rng([cfg.seed, 11, i]) for i, name in enumerate(STREAMS)}
        n = cfg.env.games
        sampling = cfg.env.deck_sampling
        made = dict(seed=cfg.seed, decks=resolve_decks(cfg.env.decks, self.rb_py), threads=cfg.env.threads, max_steps=cfg.env.max_steps, after=self.net_cfg.after_state, deck_sampling=sampling.mode, legend_share=sampling.mix, random_share=sampling.random)
        if sampling.builder > 0:
            # Plan C7b: that share of the games deal a built deck to one seat, from the list `set_built` gives.
            made["builder_share"] = sampling.builder
        self.matches = cfg.env.match
        if self.matches:
            self.env = self.rb_py.MatchEnv(n, bo3_share=cfg.env.bo3_share, side_steps=True, **made)
            # A battlefield's table row by its id, for what the opponent's-battlefield head learns from.
            self.row_of_id = {card: row for row, card in enumerate(self.table["ids"])}
        else:
            self.env = self.rb_py.VecEnv(n, **made)
        self.league = League(cfg.league)
        self.check_opponents(self.league.fixed())
        self.assign = np.zeros((n, 2), dtype=np.int32)
        # Slots dealt again in the step being answered, whose controllers were just drawn (`live_for_built`).
        self.fresh = []
        self.episode = np.zeros(n, dtype=np.int64)
        # With `MatchEnv`, `episode` counts a slot's games, and this its episodes.
        self.match_number = np.zeros(n, dtype=np.int64)
        # A game is its seed and its moves: what a checkpoint keeps of the environment.
        self.journal = [[] for _ in range(n)]
        self.rollout = Rollout(self.schema, n)
        # `ppo.overlap` (`one_update_overlapped`): the actor's frozen copy of the network, the second buffer,
        # the actor's CUDA stream; what the newest window not yet trained on started from (`play_window`),
        # whether a window waits to be trained on, and what a checkpoint asks the first window to replay.
        self.overlap = cfg.ppo.overlap
        self.actor_net = self.spare = self.actor_stream = self.resume_point = self.next_point = None
        self.window_number = 0
        self.collected = False
        self.behaviour = None
        self.pending_tail = False
        self.halt = threading.Event()
        self.actor_error = None
        self.actor_done = 0.0
        if self.overlap:
            self.actor_net = self.new_player()
            for p in self.actor_net.parameters():
                p.requires_grad_(False)
            self.spare = Rollout(self.schema, n)
            if self.device == "cuda":
                self.actor_stream = torch.cuda.Stream()
        self.update = 0
        self.seconds = 0.0
        self.totals = dict(games=0, decisions=0, errors=0, no_winner=0, snapshots=0)
        self.window_stats = self._fresh_stats()
        self.log = Log(run_dir, tensorboard)
        self.stop_reason = None
        self.low_memory_since = None
        self.draw_score = draw_value(cfg.ppo.no_winner)
        # Plan C7b, the deck builder learning from its decks' games (`rift.builder_train`). None at a share of 0: then
        # nothing here touches it, and the run is the run as it was.
        self.builder = None
        if sampling.builder > 0 and cfg.builder.found:
            # The deck finder's decks (`rift.deck_finder`), dealt as the builder's would be, with nothing learned.
            from .deck_finder import FoundDecks

            self.builder = FoundDecks(cfg.builder.found, self.rb_py, self.say)
        elif sampling.builder > 0:
            from .builder_train import DeckLearner

            self.builder = DeckLearner(cfg, run_dir, self.rb_py, self.device, self.say)

    def check_opponents(self, entries):
        """A misspelt agent or a missing model file should stop a run now, not at the first
        game against it, however much later that is."""
        for entry in entries:
            if isinstance(entry.opponent, RustAgent):
                self.env.agent_picks(entry.opponent.spec, [])

    def new_network(self):
        return RiftNet(self.schema, self.table, self.net_cfg).to(self.device).eval()

    def new_player(self):
        """A network to play with whose weights are loaded next, built without drawing on torch's own
        generator. Under `ppo.overlap` that generator is the learner's alone, so a snapshot made again when a
        checkpoint's window is replayed (`resume`) leaves it where it was."""
        with torch.random.fork_rng(devices=[]):
            return self.new_network()

    def say(self, text):
        if not self.quiet:
            print(text, flush=True)

    @staticmethod
    def _fresh_stats():
        return dict(games=0, steps=0, turns=0, seat_wins=[0, 0], random_games=0, random_seats=0, built_games=0, reasons={}, episodes=0, matches=0, match_rows=[0, 0, 0, 0], picked_first=0, side_done=0, swaps=0, plans=0, timers=dict(observe=0.0, labels=0.0, network=0.0, opponents=0.0, store=0.0, step=0.0, finish=0.0))

    def start(self):
        """A new run: the first games' seats, and the untrained network as the league's
        first snapshot and the head-to-head's starting point. `init_from` starts instead
        from another run's network: behaviour cloning's (plan B4), say."""
        if self.cfg.init_from:
            state = load_file(self.cfg.init_from)
            check_identity(state["identity"], self.identity, self.cfg.init_from)
            load_network(self.net, state["net"])
            self.say(f"network from {self.cfg.init_from}")
        self.take_snapshot()
        if self.cfg.league.target:
            self.add_target()
        self.pick_up_exploiters()
        self.league.rotate(self.rngs["league"])
        for g in range(self.cfg.env.games):
            self.assign[g] = self.league.draw(self.rngs["league"])
        if self.builder is not None:
            # The first games were dealt before there were built decks: they come as games end.
            self.builder.start(self.update)
            self.env.set_built(self.builder.dealt())
        self.save_checkpoint("u0.pt")

    def take_snapshot(self):
        weights = state_copy(self.net)
        relative = os.path.join("snapshots", f"u{self.update}.pt")
        atomic_save(weights, os.path.join(self.run_dir, relative))
        self.league.add_snapshot(self.new_player if self.overlap else self.new_network, weights, self.update, relative)
        self.totals["snapshots"] += 1

    def frozen_network(self, path):
        """Another run's network as an opponent: a checkpoint, or a file with its `identity` and `net`
        (`rift.exploit export`). Refused, with SystemExit, if it was trained on another observation or
        is not this run's shape. Built without drawing on torch's generator (`new_player`), so taking
        one in changes nothing else the run does."""
        state = load_file(path)
        check_identity(state["identity"], self.identity, path)
        net = self.new_player()
        load_network(net, state["net"])
        return net, int(state.get("update") or 0)

    def add_target(self):
        """`league.target`, in an exploiter's run (`rift.exploit`): the network it is trained to beat,
        kept in the run's folder as `league/target.pt`, so a resume needs nothing outside it."""
        path = self.cfg.league.target
        net, update = self.frozen_network(path)
        relative = os.path.join("league", "target.pt")
        atomic_save(state_copy(net), os.path.join(self.run_dir, relative))
        self.league.set_target(net, relative, path, update)
        self.say(f"target: {path}, its update {update}")

    def pick_up_exploiters(self):
        """`league.exploiter_dir`: each `.pt` file there not seen before joins the league as an exploiter,
        named `x-` and the file's name, its weights copied to `league/` in the run's folder. Between
        updates, so the next `rotate` can choose it. A file trained on other cards or of another shape is
        refused and logged, not a reason to stop the run; one that does not read is tried again next time,
        in case it was being written (`rift.exploit export` writes atomically)."""
        league = self.cfg.league
        folder = league.exploiter_dir
        if not league.exploiter_share or not folder or not os.path.isdir(folder):
            return
        for file in sorted(os.listdir(folder)):
            if not file.endswith(".pt") or file in self.league.exploiters_seen:
                continue
            path = os.path.join(folder, file)
            try:
                net, trained = self.frozen_network(path)
            except SystemExit as refused:
                self.league.exploiters_seen.add(file)
                self.log.record("exploiter_refused", self.update, dict(file=path, error=str(refused)))
                self.say(f"exploiter {path} refused: {refused}")
                continue
            except Exception as error:  # noqa: BLE001 - a file half written, say: tried again next time
                self.log.record("exploiter_unreadable", self.update, dict(file=path, error=repr(error)))
                self.say(f"exploiter {path} does not read yet: {error!r}")
                continue
            name = entry_name(file)
            relative = os.path.join("league", f"{name}.pt")
            atomic_save(state_copy(net), os.path.join(self.run_dir, relative))
            self.league.add_exploiter(net, name, self.update, relative, file)
            self.log.record("exploiter", self.update, dict(file=path, name=name, trained=trained))
            self.say(f"exploiter {name} joins the league, from {path}")

    def draw_hidden_names(self, net=None):
        """One set per window, for playing and for its update: `CardEncoder.hide_names`. Returns
        them, or None without name dropout."""
        net = self.net if net is None else net
        chance = self.net_cfg.name_dropout
        if chance > 0:
            hidden = self.rngs["names"].random(net.cards.n_cards) < chance
            hidden = torch.from_numpy(hidden).to(self.device)
            net.cards.hide_names(hidden)
            return hidden
        return None

    def collect(self, net=None, stop_early=False):
        """Step every game `steps_per_update` times, with `net`, the live network by default. With
        `stop_early` (the overlapped actor), stop at the next step once the run is stopping: a checkpoint
        replays that window from its start."""
        cfg = self.cfg
        net = self.net if net is None else net
        env, rollout, stats = self.env, self.rollout, self.window_stats
        timers = stats["timers"]
        net.eval()
        rollout.names = self.draw_hidden_names(net)
        n = cfg.env.games
        clock = time.perf_counter
        for _ in range(cfg.ppo.steps_per_update):
            if stop_early and (self.stop_reason or self.halt.is_set()):
                break
            t0 = clock()
            obs = env.observe()
            t1 = clock()
            timers["observe"] += t1 - t0
            labels = env.labels()
            rollout.note_moves(labels["last_move"])
            t2 = clock()
            timers["labels"] += t2 - t1
            waiting = np.nonzero(obs["awaiting"])[0]
            seats = obs["actor"][waiting].astype(np.int64)
            who = self.assign[waiting, seats]
            picks = np.zeros(len(waiting), dtype=np.int64)
            if cfg.ppo.skip_forced:
                # One legal move is no decision: move 0, no network, no row.
                who = np.where(np.array(env.move_counts())[waiting] == 1, FORCED, who)
            live = who == LIVE
            if live.any():
                games = waiting[live]
                ctx = context(env, obs, self.rngs["act"], self.device, self.amp, cfg.ppo.act_chunk)
                t3 = clock()
                chosen, logp, value = play_network(net, obs, games, ctx)
                t4 = clock()
                timers["network"] += t4 - t3
                legal = obs["action_mask"][games].sum(1)
                kinds = obs["kind"][games].copy() if self.matches else None
                episodes = self.episode[games] if kinds is None else np.where(kinds == 0, self.episode[games], self.match_number[games])
                rollout.add(obs, labels, games, seats[live], episodes, chosen, logp, 1.0 / (1.0 + np.exp(-value)), legal, kinds)
                if kinds is not None:
                    self.count_match_rows(kinds, chosen, obs, games)
                timers["store"] += clock() - t4
                picks[live] = chosen
            t3 = clock()
            ctx = context(env, obs, self.rngs["opponent"], self.device, self.amp, cfg.ppo.act_chunk)
            for id in np.unique(who[(who != LIVE) & (who != FORCED)]).tolist():
                chosen = who == id
                picks[chosen] = self.league.entries[id].opponent.act(ctx, waiting[chosen])
            t4 = clock()
            timers["opponents"] += t4 - t3
            answer = picks.tolist() if len(waiting) == n else dict(zip(waiting.tolist(), picks.tolist()))
            finished = env.step(answer)
            t5 = clock()
            timers["step"] += t5 - t4
            for g, pick in zip(waiting.tolist(), picks.tolist()):
                self.journal[g].append(pick)
            self.totals["decisions"] += len(waiting)
            for game in finished:
                if not self.matches:
                    self.finish_game(game)
                elif game["type"] == "game":
                    self.finish_match_game(game)
                else:
                    self.finish_episode(game)
            self.live_for_built(env)
            timers["finish"] += clock() - t5
            self.check_memory()

    @staticmethod
    def order_signal(rollout, window):
        """What the update learns turn order from: of the window's turn-order rows (`kind` 3; row 0 goes first), how
        many went first, and the mean advantage, return (the match's result through GAE) and value of those that went
        first and of those that went second. Going first won 0.578 of best-of-threes against the network's own choice
        at update 189 of the fourth run, which by then went second in about 60% of its choices (plan/STATUS.md): a
        signal that favours going second is learnt from the wrong thing."""
        f = rollout.fields
        rows = window.index
        kinds = f["kind"][rows]
        per_kind = {}
        for name, kind in (("sideboard", 1), ("battlefield", 2), ("order", 3)):
            m = kinds == kind
            if m.any():
                per_kind[f"match_adv_mean_{name}"] = float(window.advantages[m].mean())
                per_kind[f"match_adv_std_{name}"] = float(window.advantages[m].std())
        order = kinds == 3
        if not order.any():
            return per_kind
        first = order & (f["action"][rows] == 0)
        second = order & (f["action"][rows] != 0)
        out = dict(per_kind, order_rows=int(order.sum()), order_first_share=float(first.sum() / order.sum()))
        for name, m in (("first", first), ("second", second)):
            if m.any():
                out[f"order_adv_{name}"] = float(window.advantages[m].mean())
                out[f"order_ret_{name}"] = float(window.returns[m].mean())
                out[f"order_value_{name}"] = float(f["value"][rows][m].mean())
        return out

    def live_for_built(self, env):
        """With `builder.live_only`, a slot just dealt a built deck has the live network on both sides, whatever the
        league drew, so every game of a built deck counts toward its score (`DeckLearner.record`). The draw is made
        all the same, so the league's generator moves as it would have."""
        if self.fresh and self.builder is not None and self.cfg.builder.live_only:
            held = {slot for slot, _, _ in env.built_seats()}
            for g in self.fresh:
                if g in held:
                    self.assign[g] = (LIVE, LIVE)
        self.fresh.clear()

    def count_match_rows(self, kinds, chosen, obs, games):
        """What the live network chose around its games, for the log."""
        stats = self.window_stats
        for kind in (1, 2, 3):
            stats["match_rows"][kind] += int((kinds == kind).sum())
        stats["match_rows"][0] += int((kinds == 0).sum())
        # `first` is the order question's row 0. A sideboard's second step has a row 0 of its own.
        stats["picked_first"] += int(((kinds == 3) & (chosen == 0)).sum())
        verbs = obs["action"][games, chosen, self.schema["tables"]["action"]["columns"].index("verb")]
        stats["side_done"] += int(((kinds == 1) & (verbs == self.schema["verbs"].index("sideDone"))).sum())

    def check_memory(self):
        """Stop cleanly if free RAM stays too low. Another agent's linker can take it for
        a moment on this PC, and that alone is no reason to stop."""
        run = self.cfg.run
        if not run.ram_stop_mb:
            return
        if psutil.virtual_memory().available >= run.ram_stop_mb * MB:
            self.low_memory_since = None
        elif self.low_memory_since is None:
            self.low_memory_since = time.perf_counter()
        elif time.perf_counter() - self.low_memory_since > run.ram_stop_seconds:
            self.stop_reason = self.stop_reason or f"free RAM under {run.ram_stop_mb} MB for {run.ram_stop_seconds} seconds"

    def finish_game(self, game):
        g = game["game"]
        episode = int(self.episode[g])
        reason = game["reason"]
        stats = self.window_stats
        stats["reasons"][reason] = stats["reasons"].get(reason, 0) + 1
        if reason == "error":
            # Not trained on: its rows go when the window closes.
            self.rollout.end_game(g, episode, DROPPED)
            self.totals["errors"] += 1
            self.log.record("engine_error", self.update, dict(game=g, episode=episode, seed=game["seed"], legends=game["legends"], error=game["error"]))
        else:
            winner = game["winner"]
            if winner is None:
                scores = (self.draw_score, self.draw_score)
                self.totals["no_winner"] += 1
            else:
                scores = (1.0, 0.0) if winner == "p1" else (0.0, 1.0)
                stats["seat_wins"][0 if winner == "p1" else 1] += 1
            self.rollout.end_game(g, episode, scores)
            self.league.record(self.assign[g], scores)
            self.totals["games"] += 1
            stats["games"] += 1
            stats["steps"] += game["steps"]
            stats["turns"] += game["turn"]
            self.count_random_decks(game["random_decks"])
            self.count_built(game.get("built"))
            if self.builder is not None:
                self.builder.record(game["built"], self.assign[g], scores)
        self.episode[g] = episode + 1
        self.journal[g] = []
        self.assign[g] = self.league.draw(self.rngs["league"])
        self.fresh.append(g)

    def finish_match_game(self, game):
        """A game of a `MatchEnv` episode ended. Its decisions are trained on this game's result;
        the match decisions wait for `finish_episode`."""
        g = game["slot"]
        counter = int(self.episode[g])
        reason = game["reason"]
        stats = self.window_stats
        stats["reasons"][reason] = stats["reasons"].get(reason, 0) + 1
        if reason == "error":
            self.rollout.end_game(g, counter, DROPPED)
            self.totals["errors"] += 1
            self.log.record("engine_error", self.update, dict(game=g, episode=game["episode"], error=game["no_result"]["error"]))
        else:
            record = game.get("record")
            if record is None:
                scores = (self.draw_score, self.draw_score)
                self.totals["no_winner"] += 1
                stats["steps"] += game["no_result"]["steps"]
            else:
                scores = (1.0, 0.0) if record["winner"] == "a" else (0.0, 1.0)
                stats["seat_wins"][0 if record["winner"] == record["first"] else 1] += 1
                stats["steps"] += record["steps"]
                stats["turns"] += record["turns"]
                presented = record["presented"]
                rows = [self.row_of_id.get(presented[side], -1) for side in "ab"]
                self.rollout.note_presented(g, rows)
                if record["game"] > 1:
                    for side in "ab":
                        stats["swaps"] += len(record["swaps"][side])
                        stats["plans"] += 1
            self.rollout.end_game(g, counter, scores)
            self.league.record(self.assign[g], scores)
            self.totals["games"] += 1
            stats["games"] += 1
            self.count_random_decks(game["random_decks"].values())
            built = game.get("built")
            self.count_built(None if built is None else (built["a"], built["b"]))
        self.episode[g] = counter + 1

    def count_random_decks(self, seats):
        """A played game's seats dealt a random legal deck (`env.deck_sampling.random`), for the log."""
        random = sum(bool(seat) for seat in seats)
        self.window_stats["random_seats"] += random
        self.window_stats["random_games"] += int(random > 0)

    def count_built(self, seats):
        """A played game with a built deck in a seat (`env.deck_sampling.builder`), for the log. `seats` is each
        seat's built deck or -1, or None from an environment that has none."""
        if seats is not None and max(seats) >= 0:
            self.window_stats["built_games"] += 1

    def finish_episode(self, game):
        """An episode of a `MatchEnv` ended: its match decisions can now be trained on, and the
        slot goes to new controllers. The environment has already dealt it again."""
        g = game["slot"]
        number = int(self.match_number[g])
        no_result = game.get("no_result")
        if game["winner"] is not None:
            scores = (1.0, 0.0) if game["winner"] == "a" else (0.0, 1.0)
        elif no_result is not None and no_result["reason"] == "error":
            scores = DROPPED
        else:
            scores = (self.draw_score, self.draw_score)
        self.rollout.end_match(g, number, scores)
        if self.builder is not None and scores is not DROPPED:
            # A built deck's result in `MatchEnv` is its episode's: a single game's, or the match's.
            self.builder.record((game["built"]["a"], game["built"]["b"]), self.assign[g], scores)
        stats = self.window_stats
        stats["episodes"] += 1
        stats["matches"] += int(game["kind"] == "bo3")
        self.match_number[g] = number + 1
        self.journal[g] = []
        self.assign[g] = self.league.draw(self.rngs["league"])
        self.fresh.append(g)

    def one_update(self):
        if self.overlap:
            return self.one_update_overlapped()
        cfg = self.cfg
        if self.device == "cuda":
            torch.cuda.reset_peak_memory_stats()
        t0 = time.perf_counter()
        if self.update % cfg.league.rotate_every == 0:
            self.league.rotate(self.rngs["league"])
        self.collect()
        t1 = time.perf_counter()
        stored = dict(rollout_mb_used=self.rollout.nbytes_used / MB, rollout_mb_allocated=self.rollout.nbytes_allocated / MB, decisions_stored=self.rollout.size, bytes_per_decision=self.rollout.obs.nbytes_used / max(1, self.rollout.size))
        if self.matches:
            ppo_module.refresh_match_rows(self.net, self.rollout, self.rollout.match_rows_ending(), cfg.ppo.chunk, cfg.ppo.train_tokens, self.device, self.amp)
        window = self.rollout.close(cfg.ppo.gamma, cfg.ppo.lam, cfg.match.lam)
        accuracy = window.value_accuracy
        game_rows = self.rollout.fields["kind"][window.index] == 0
        returns = window.returns[game_rows]
        values = self.rollout.fields["value"][window.index][game_rows]
        explained = 1.0 - float(np.var(returns - values)) / max(float(np.var(returns)), 1e-9) if len(returns) else float("nan")
        total_updates = cfg.run.updates
        lr = lr_at(cfg.ppo, self.update, total_updates)
        for group in self.optimizer.param_groups:
            group["lr"] = lr
        entropy_weight = entropy_at(cfg.ppo, self.update, total_updates)
        match_entropy = match_entropy_at(cfg.match, self.update, total_updates)
        t2 = time.perf_counter()
        signal = self.order_signal(self.rollout, window) if self.matches else {}
        metrics = ppo_module.update(self.net, self.optimizer, self.scaler, self.rollout, window, cfg, entropy_weight, self.rngs["batches"], self.device, self.amp, match_entropy=match_entropy)
        metrics.update(signal)
        t3 = time.perf_counter()
        self.rollout.next_window()
        self.update += 1
        self.end_update()
        self.seconds += t3 - t0
        self.report(metrics, stored, accuracy, explained, lr, entropy_weight, t1 - t0, t3 - t2, len(window.index), self.window_stats, match_entropy=match_entropy)
        self.window_stats = self._fresh_stats()

    def end_update(self):
        """What comes after an update in the league: a snapshot when one is due, new exploiters, and retired
        ones no game plays against let go. And the deck builder's turn (`DeckLearner.step`), with neither side
        playing or training."""
        if self.update % self.cfg.league.snapshot_every == 0:
            self.take_snapshot()
        self.pick_up_exploiters()
        self.league.drop_unused(self.assign)
        if self.builder is not None and self.builder.step(self.update):
            # Decks with enough games scored, the builder taught by them, fresh decks dealt from the next game on.
            self.env.set_built(self.builder.dealt())

    def one_update_overlapped(self):
        """`ppo.overlap`: train on the window played during the last update while an actor thread plays the next.

        **Two buffers.** The actor plays window N+1 into one with a copy of the network made as the window starts and
        never changed during it, on a CUDA stream of its own; the learner meanwhile trains on window N, in the other,
        and then they swap. The actor's Rust steps and Torch's kernels let go of the interpreter, which is what lets
        the two run at once.

        **What a window keeps of its playing:** the log-probabilities and values as played, so PPO's ratio is the
        importance ratio against a policy one update older than the learner's (`staleness`, and `approx_kl` against
        it, in the log); its hidden names, which the learner trains it with; the league's draws for its games and the
        snapshots that played them.

        **Match rows** that end with the window are scored again with the learner's network as it is before training
        on it, and the window's names, as `refresh_match_rows` always was: a row played several updates ago has no
        useful ratio against what played it, and the policy the update starts from is what PPO bounds its step from.
        The actor's copy would be an update further back, for nothing.

        **Between updates** neither plays nor trains: the window just played is closed, its held rows start the next,
        and the league changes (a snapshot, retiring one) take effect from the window after. The first window of a
        process plays alone. Returns without training if the run was told to stop while it played."""
        cfg = self.cfg
        clock = time.perf_counter
        if self.device == "cuda":
            torch.cuda.reset_peak_memory_stats()
        t0 = clock()
        if not self.collected:
            self.start_window(self.update, self.rollout._select(np.arange(self.rollout.size)), self.pending_tail)
            self.play_window()
            if self.stop_reason:
                return
            self.collected = True
            if self.pending_tail:
                # The window a checkpoint was taken in is played again: now what followed it there.
                self.end_update()
                self.pending_tail = False
        t1 = clock()
        learn, stats = self.rollout, self.window_stats
        staleness = self.update - learn.played_by
        self.net.cards.hide_names(learn.names)
        if learn.names is not None and self.actor_stream is not None:
            # Made on the actor's stream and read now on this one: not to be handed back to the actor before.
            learn.names.record_stream(torch.cuda.current_stream())
        stored = dict(rollout_mb_used=learn.nbytes_used / MB, rollout_mb_allocated=(learn.nbytes_allocated + self.spare.nbytes_allocated) / MB, decisions_stored=learn.size, bytes_per_decision=learn.obs.nbytes_used / max(1, learn.size))
        if self.matches:
            ppo_module.refresh_match_rows(self.net, learn, learn.match_rows_ending(), cfg.ppo.chunk, cfg.ppo.train_tokens, self.device, self.amp)
        window = learn.close(cfg.ppo.gamma, cfg.ppo.lam, cfg.match.lam)
        accuracy = window.value_accuracy
        game_rows = learn.fields["kind"][window.index] == 0
        returns = window.returns[game_rows]
        values = learn.fields["value"][window.index][game_rows]
        explained = 1.0 - float(np.var(returns - values)) / max(float(np.var(returns)), 1e-9) if len(returns) else float("nan")
        self.rollout, self.spare = self.spare, learn
        self.rollout.next_window(learn.held)
        self.window_stats = self._fresh_stats()
        self.start_window(self.update + 1, learn.held, True)
        self.actor_error = None
        actor = threading.Thread(target=self.actor_thread, name="actor", daemon=True)
        actor.start()
        total_updates = cfg.run.updates
        lr = lr_at(cfg.ppo, self.update, total_updates)
        for group in self.optimizer.param_groups:
            group["lr"] = lr
        entropy_weight = entropy_at(cfg.ppo, self.update, total_updates)
        match_entropy = match_entropy_at(cfg.match, self.update, total_updates)
        t2 = clock()
        try:
            weighting = self.clip_at_proximal(learn, window) if cfg.ppo.overlap_clip == "proximal" and staleness > 0 else {}
            signal = self.order_signal(learn, window) if self.matches else {}
            metrics = ppo_module.update(self.net, self.optimizer, self.scaler, learn, window, cfg, entropy_weight, self.rngs["batches"], self.device, self.amp, match_entropy=match_entropy)
            metrics.update(signal)
        except BaseException:
            self.halt.set()
            actor.join()
            self.halt.clear()
            raise
        t3 = clock()
        while actor.is_alive():
            # In steps, so that a signal's handler (`main`) runs meanwhile, and the actor hears it.
            actor.join(0.1)
        t4 = clock()
        if self.actor_error is not None:
            raise self.actor_error
        if self.actor_stream is not None:
            # Before a snapshot it played with is let go (`end_update`).
            self.actor_stream.synchronize()
        self.update += 1
        self.end_update()
        t5 = clock()
        self.seconds += t5 - t0
        playing = self.window_stats["collect_seconds"]
        overlap = dict(
            staleness=staleness,
            wall_seconds=t5 - t0,
            first_window_seconds=t1 - t0,
            wait_learner_seconds=t4 - t3,
            wait_actor_seconds=max(0.0, t3 - self.actor_done),
            serial_seconds=(t2 - t1) + (t5 - t4),
            overlap_fraction=min(playing, t3 - t2) / max(t5 - t1, 1e-9),
            **weighting,
        )
        self.report(metrics, stored, accuracy, explained, lr, entropy_weight, playing, t3 - t2, len(window.index), stats, overlap, match_entropy)
        return True

    def clip_at_proximal(self, rollout, window):
        """`ppo.overlap_clip: proximal`, decoupled PPO (Hilton et al. 2021, "Batch size-invariance for policy
        optimization"). The window's rows are scored again with the learner's network as the update starts, which PPO's
        ratio and clip then measure from, and each row's advantage is weighted by the ratio of that network's
        probability to the one that played, at most `PROXIMAL_WEIGHT_CAP`: the surrogate is linear in the advantage, so
        that is the importance weight, outside the clip. Clipped against the copy that played (`behaviour`), an update
        may take the policy only as far from it as one update should go, and the update before has already gone much
        of that way: over 40 updates of `local.yaml` the entropy per choice fell from 1.51 to 1.02, against 0.73 without
        overlap, with two to four times the KL and clip fraction. In the learner's own time, before `ppo.update`; one
        pass over the window, without gradients. Returns what it logs."""
        cfg = self.cfg
        rows = window.index
        if not len(rows):
            return {}
        f = rollout.fields
        behaviour = f["logp"][rows].copy()
        sizes = ppo_module.sizes_of(rollout.obs, self.net.BOARD_TABLES)
        self.net.eval()
        with torch.inference_mode():
            for part in ppo_module.chunks_of(rows, sizes, cfg.ppo.chunk, cfg.ppo.train_tokens):
                # Its rows in use alone, padded on the GPU (`ppo.send`), as the learner's own passes.
                t = ppo_module.send(self.device, rollout.obs.take_rows(part))[0]
                with torch.autocast("cuda", dtype=torch.float16, enabled=self.amp):
                    out = self.net(t, heads="policy_value", cut=True)
                actions = torch.from_numpy(f["action"][part].astype(np.int64)).to(self.device)
                f["logp"][part] = ppo_module.masked_policy(out["policy"], actions)[0].cpu().numpy()
        proximal = f["logp"][rows]
        weight = np.minimum(np.exp(proximal - behaviour), PROXIMAL_WEIGHT_CAP).astype(np.float32)
        window.advantages = window.advantages * weight
        return dict(behaviour_kl=float(np.mean(behaviour - proximal)), proximal_weight_mean=float(weight.mean()), proximal_weight_capped=float((weight >= PROXIMAL_WEIGHT_CAP).mean()))

    def start_window(self, number, held, tail):
        """Set the actor up for window `number` (`one_update_overlapped`), between updates: the weights it plays with,
        the learner's as they are now unless a checkpoint gave others (`resume`). `held` are the rows the window starts
        with and `tail` whether an `end_update` comes after it starts: what a checkpoint keeps (`play_window`)."""
        self.window_number = number
        self.next_point = dict(held=held, tail=tail)
        if self.actor_stream is not None:
            # The actor's last window is done with these weights before they are written.
            torch.cuda.current_stream().wait_stream(self.actor_stream)
        if self.behaviour is not None:
            weights, played_by = self.behaviour
            self.behaviour = None
        else:
            weights, played_by = self.net.state_dict(), self.update
        self.actor_net.load_state_dict(weights)
        self.actor_net.clear_cache()
        self.rollout.played_by = played_by
        if self.actor_stream is not None:
            # And its first pass reads them, and any snapshot just made, as written.
            self.actor_stream.wait_stream(torch.cuda.current_stream())

    def play_window(self):
        """The actor's window. First, as it starts, what a checkpoint keeps of the playing side: that side runs a
        window ahead of the learner, and a checkpoint is taken between updates with a window played and not yet
        trained on, so it saves where that window began, and resuming plays it again (`resume`). Taken here, in the
        actor's time: reading every slot's deal for `deals_digest` takes a quarter of a second at 4,096 games."""
        began = time.perf_counter()
        point = dict(self.next_point)
        point.update(
            league=self.league.state_dict(),
            assign=self.assign.copy(),
            episode=self.episode.copy(),
            match_number=self.match_number.copy(),
            journal=[list(moves) for moves in self.journal],
            deals=self.deals_digest(),
            rngs={name: self.rngs[name].bit_generator.state for name in PLAYING_STREAMS},
            totals=dict(self.totals),
            played_by=self.rollout.played_by,
        )
        if self.builder is not None:
            # All of it: the window's games add to its decks' results, and the end of the update after it (replayed
            # on resuming, `pending_tail`) scores and trains on them.
            point.update(builder=self.builder.state_dict(), built_slots=self.env.built_slots())
        self.resume_point = point
        try:
            if self.window_number % self.cfg.league.rotate_every == 0:
                self.league.rotate(self.rngs["league"])
            if self.actor_stream is None:
                self.collect(self.actor_net, stop_early=True)
            else:
                with torch.cuda.stream(self.actor_stream):
                    self.collect(self.actor_net, stop_early=True)
        finally:
            self.actor_done = time.perf_counter()
            self.window_stats["collect_seconds"] = self.actor_done - began

    def actor_thread(self):
        try:
            self.play_window()
        except BaseException as error:
            self.actor_error = error

    def report(self, metrics, stored, accuracy, explained, lr, entropy_weight, collect_s, update_s, trained, stats, overlap=None, match_entropy=None):
        """`stats` are the window's that was trained on. With `overlap` (`one_update_overlapped`), `collect_s` is
        the actor's time playing the next window meanwhile, and the rate is over the update's wall clock.
        `match_entropy` is the match rows' own entropy weight, None while they share `entropy_weight`."""
        cfg = self.cfg
        games = stats["games"]
        wall = overlap["wall_seconds"] if overlap else collect_s + update_s
        process = psutil.Process().memory_info()
        peak = peak_rss_mb(process)
        record = dict(
            collect_seconds=collect_s,
            update_seconds=update_s,
            trained_rows=trained,
            lr=lr,
            entropy_weight=entropy_weight,
            value_accuracy=accuracy,
            explained_variance=explained,
            games=games,
            games_total=self.totals["games"],
            decisions_total=self.totals["decisions"],
            errors_total=self.totals["errors"],
            agent_errors_total=self.env.agent_errors,
            no_winner_total=self.totals["no_winner"],
            seconds_total=self.seconds,
            games_per_second=games / max(wall, 1e-9),
            decisions_per_second_playing=cfg.env.games * cfg.ppo.steps_per_update / max(collect_s, 1e-9),
            seat0_win_rate=stats["seat_wins"][0] / games if games else float("nan"),
            game_decisions=stats["steps"] / games if games else float("nan"),
            game_turns=stats["turns"] / games if games else float("nan"),
            # `env.deck_sampling.random`: the games with a random legal deck in either seat, and the seats.
            random_deck_games=stats["random_games"] / games if games else float("nan"),
            random_deck_seats=stats["random_seats"] / (2 * games) if games else float("nan"),
            ram_process_mb=process.rss / MB,
            ram_private_mb=process.private / MB if hasattr(process, "private") else 0.0,
            ram_free_mb=psutil.virtual_memory().available / MB,
            # For finding a kill for memory (port/CLOUD.md): the process's peak so far, and the container's own count.
            **({} if peak is None else dict(ram_peak_mb=peak)),
            **container_memory(),
            **stored,
            **metrics,
            **(overlap or {}),
        )
        if self.device == "cuda":
            record["gpu_peak_mb"] = torch.cuda.max_memory_allocated() / MB
            record["gpu_reserved_mb"] = torch.cuda.max_memory_reserved() / MB
        for name, value in stats["timers"].items():
            record[f"time_{name}"] = value
        for entry in self.league.entries.values():
            if entry.kind != "live" and entry.total_games:
                record[f"league_{entry.name}_win_rate"] = entry.win_rate()
                record[f"league_{entry.name}_games"] = entry.total_games
        target = self.league.target
        if target is not None:
            # What `run.stop_win_rate` reads: decayed as PFSP's, with its prior of one win in two.
            record["target_win_rate"] = target.win_rate()
            record["target_games"] = target.total_games
        exploiters = self.league.exploiters()
        if exploiters:
            record["exploiters"] = len(exploiters)
        if stats["reasons"]:
            record["reasons"] = stats["reasons"]
        if self.matches:
            rows = stats["match_rows"]
            record.update(
                episodes=stats["episodes"],
                matches=stats["matches"],
                decisions_sideboard=rows[1],
                decisions_battlefield=rows[2],
                decisions_order=rows[3],
                chose_first_rate=stats["picked_first"] / rows[3] if rows[3] else float("nan"),
                side_done_rate=stats["side_done"] / rows[1] if rows[1] else float("nan"),
                swaps_per_plan=stats["swaps"] / stats["plans"] if stats["plans"] else float("nan"),
                side_done_bias=float(self.net.side_done_bias.detach().cpu()),
            )
            if match_entropy is not None:
                record["match_entropy_weight"] = match_entropy
        if self.builder is not None:
            # Plan C7b: the games with a built deck, and what the builder's turn after this update measured.
            record["builder_games"] = stats["built_games"]
            record["builder_game_share"] = stats["built_games"] / games if games else float("nan")
            record.update(self.builder.metrics)
        self.log.record("update", self.update, record)
        if self.update % cfg.run.log_every == 0:
            shown = self.league.fixed() + ([target] if target is not None else []) + [e for e in exploiters if e.id in self.league.active]
            fixed = " ".join(f"{e.name} {e.win_rate():.2f}" for e in shown)
            # What a blow-up looks like before it freezes the network (ppo.MIN_LOSS_SCALE).
            trouble = "".join(f" {name} {metrics[name]:.0f}" for name in ("skipped_steps", "nonfinite_chunks", "loss_scale_floored") if metrics.get(name))
            scale = f" scale {metrics['loss_scale']:.0f}" if "loss_scale" in metrics else ""
            if overlap:
                # Playing | training, the update's wall clock, and how long the learner, then the actor, waited.
                timing = f"{collect_s:5.1f}s|{update_s:5.1f}s {wall:5.1f}s wait {overlap['wait_learner_seconds']:.1f}/{overlap['wait_actor_seconds']:.1f}s"
            else:
                timing = f"{collect_s:5.1f}s+{update_s:5.1f}s"
            # The match decisions' own KL and entropy (`ppo.update`), when some were trained on this update.
            matched = f" match kl {metrics['match_approx_kl']:.3g} ent {metrics['match_entropy']:.2f}" if "match_approx_kl" in metrics else ""
            built = self.builder_line(record) if self.builder is not None else ""
            self.say(f"u{self.update:5} {timing} games {games:4} ({record['games_per_second']:.1f}/s) ent {metrics.get('entropy_choices', 0):.2f} kl {metrics.get('approx_kl', 0):.4f} clip {metrics.get('clip_fraction', 0):.2f} value {metrics.get('value_loss', 0):.3f} acc {accuracy:.2f} ev {explained:.2f} hidden {metrics.get('hidden_accuracy', 0):.2f}{matched}{built} league: {fixed} ram {record['ram_private_mb'] or record['ram_process_mb']:.0f}MB free {record['ram_free_mb']:.0f}MB gpu {record.get('gpu_peak_mb', 0):.0f}MB{scale}{trouble}")

    @staticmethod
    def builder_line(record):
        """The deck builder's part of the console line: its share of games, decks scored this time and their mean
        score, and on a learning step its KL from the warm start (a deck) and entropy (a step)."""
        text = f" built {record['builder_game_share']:.2f}"
        if "builder_scored" in record:
            text += f" scored {record['builder_scored']} {record['builder_score_mean']:+.3f}"
        if "builder_loss" in record:
            text += f" bkl {record['builder_kl_warm_deck']:.2f} bent {record['builder_entropy']:.2f}"
        return text

    def evaluate(self):
        """Argmax and sampled, both seats, paired seeds, against each fixed opponent, on
        each deck set. The same deals every time, so the curve's points are paired too.
        This draws only on its own generator and touches nothing a resume needs."""
        cfg = self.cfg
        t0 = time.perf_counter()
        self.net.cards.hide_names(None)
        self.net.eval()
        record = {}
        for deck_set in cfg.eval.deck_sets:
            decks = resolve_decks(deck_set, self.rb_py)
            for mode in cfg.eval.modes:
                for name in cfg.eval.opponents:
                    rng = np.random.default_rng([cfg.eval.seed, self.update])
                    agent = NetworkOpponent(self.net, "live", mode == "greedy")
                    opponent = make_fixed(name)
                    result = summarize(play_pairs(self.rb_py, agent, opponent, decks, cfg.eval.deals, cfg.eval.seed, cfg.env.threads, self.device, self.amp, cfg.ppo.act_chunk, rng, cfg.env.max_steps, after=self.net_cfg.after_state))
                    tag = re.sub(r"[^\w.-]+", "_", f"{name}_{deck_set if isinstance(deck_set, str) else 'listed'}_{mode}")
                    record[f"{tag}_win_rate"] = result["win_rate"]
                    record[f"{tag}_ci_low"] = result["ci_low"]
                    record[f"{tag}_ci_high"] = result["ci_high"]
                    record[f"{tag}_p1"] = result["seats"]["p1"]["win_rate"]
                    record[f"{tag}_p2"] = result["seats"]["p2"]["win_rate"]
                    record[f"{tag}_decisions"] = result["mean_decisions"]
                    record[f"{tag}_turns"] = result["mean_turns"]
                    record[f"{tag}_errors"] = result["errors"]
                    record[f"{tag}_agent_errors"] = result["agent_errors"]
                    record[f"{tag}_no_winner"] = sum(v for k, v in result["reasons"].items() if k not in ("winner", "error"))
                    self.say(f"  eval u{self.update} {tag}: {result['win_rate']:.3f} ({result['ci_low']:.3f}, {result['ci_high']:.3f}), p1 {result['seats']['p1']['win_rate']:.3f}, p2 {result['seats']['p2']['win_rate']:.3f}, {result['mean_decisions']:.0f} decisions")
            if cfg.env.match and cfg.eval.match_deals:
                rng = np.random.default_rng([cfg.eval.seed, self.update, 7])
                result = summarize_match(play_match_pairs(self.rb_py, self.net, decks, cfg.eval.match_deals, cfg.eval.seed, cfg.env.threads, self.device, self.amp, cfg.ppo.act_chunk, rng, max_steps=cfg.env.max_steps, after=self.net_cfg.after_state))
                tag = re.sub(r"[^\w.-]+", "_", f"gate_{deck_set if isinstance(deck_set, str) else 'listed'}")
                record[f"{tag}_win_rate"] = result["win_rate"]
                record[f"{tag}_ci_low"] = result["ci_low"]
                record[f"{tag}_ci_high"] = result["ci_high"]
                self.say(f"  eval u{self.update} {tag}: {result['win_rate']:.3f} ({result['ci_low']:.3f}, {result['ci_high']:.3f}) against random match decisions")
        record["seconds"] = time.perf_counter() - t0
        self.log.record("eval", self.update, record)
        return record

    def deals_digest(self):
        """What the games in progress are: every slot's seed and both lists."""
        digest = hashlib.sha256()
        for g in range(self.cfg.env.games):
            info = self.env.info(g)
            digest.update(str(info["seed"]).encode())
            for deck in info["decks"]:
                digest.update(deck.encode())
        return digest.hexdigest()

    def save_checkpoint(self, name="latest.pt"):
        cuda = torch.cuda.get_rng_state_all() if self.device == "cuda" else None
        rng_numpy = {name: rng.bit_generator.state for name, rng in self.rngs.items()}
        point = self.resume_point
        if point is None:
            point = dict(totals=self.totals, league=self.league.state_dict(), assign=self.assign, episode=self.episode, match_number=self.match_number, journal=self.journal, held=self.rollout._select(np.arange(self.rollout.size)), deals=self.deals_digest())
            if self.builder is not None:
                point.update(builder=self.builder.state_dict(), built_slots=self.env.built_slots())
        else:
            # `ppo.overlap`: the playing side as the window not yet trained on began (`play_window`).
            rng_numpy.update(point["rngs"])
        state = dict(
            format="rift-ppo/1",
            update=self.update,
            seconds=self.seconds,
            totals=point["totals"],
            config=self.cfg.raw,
            identity=self.identity,
            net=state_copy(self.net),
            optimizer=self.optimizer.state_dict(),
            scaler=self.scaler.state_dict(),
            league=point["league"],
            assign=point["assign"].copy(),
            episode=point["episode"].copy(),
            match_number=point["match_number"].copy(),
            journal=[np.array(moves, dtype=np.int16) for moves in point["journal"]],
            held=point["held"],
            deals=point["deals"],
            rng_numpy=rng_numpy,
            rng_torch=torch.get_rng_state(),
            rng_cuda=cuda,
        )
        if self.resume_point is not None:
            # The weights that played that window, to play it again with, and whether the end of the update after
            # it (`end_update`) had run since it began: it has, unless the run stopped during a replay before it.
            state["overlap"] = dict(behaviour=state_copy(self.actor_net), played_by=point["played_by"], tail=point["tail"])
        if self.builder is not None:
            # The deck builder (plan C7b), and each game's built deck, which `restore` deals again.
            state["builder"] = point["builder"]
            state["built_slots"] = point["built_slots"]
        atomic_save(state, os.path.join(self.run_dir, name))

    def resume(self, path):
        state = load_file(path)
        check_identity(state["identity"], self.identity, path)
        saved = dict(state["config"])
        sampling = saved["env"].get("deck_sampling")
        if sampling is not None and "random" not in sampling:
            # From before `env.deck_sampling.random`, which dealt no random decks: the same deals as 0.
            saved["env"] = dict(saved["env"], deck_sampling=dict(sampling, random=0.0))
        for section in ("seed", "env", "net"):
            if without_builder_share(saved[section]) != without_builder_share(self.cfg.raw[section]):
                raise SystemExit(f"{path} was made with a different {section}: {saved[section]} there, {self.cfg.raw[section]} here")
        self.update = state["update"]
        self.seconds = state["seconds"]
        self.totals = dict(state["totals"])
        self.net.load_state_dict(state["net"])
        self.optimizer.load_state_dict(state["optimizer"])
        self.scaler.load_state_dict(state["scaler"])
        self.league.load_state_dict(state["league"], self.run_dir, self.new_network)
        if self.cfg.league.target and self.league.target is None:
            # A run that had no target is given one: from now on, `league.target_share` of its new games.
            self.add_target()
        # Any that came while it was stopped. They change the window an overlapped checkpoint replays: new games
        # are new information, not a run that did not stop.
        self.pick_up_exploiters()
        self.assign = state["assign"].copy()
        self.episode = state["episode"].copy()
        self.match_number = state["match_number"].copy()
        self.journal = [moves.tolist() for moves in state["journal"]]
        numbers = self.match_number if self.matches else self.episode
        games = [(g, int(numbers[g]), moves) for g, moves in enumerate(self.journal)]
        if "built_slots" in state:
            # Plan C7b: each game's built deck, as it was dealt from a list that has moved on since.
            self.env.restore(games, built=state["built_slots"])
        else:
            self.env.restore(games)
        # A replay can succeed on the wrong game: the card table says nothing of the pool's
        # lists, and `pool` is whatever the manifest says today.
        if state.get("deals") is not None and state["deals"] != self.deals_digest():
            raise SystemExit(f"{path} was made with other decks: the games in progress are not the same lists. The pool may have changed: start a new run, with init_from to keep the network")
        if self.builder is not None:
            # From a checkpoint without one (the share was 0 there) the builder starts now, from `builder.init`.
            if state.get("builder") is not None:
                self.builder.load_state_dict(state["builder"])
            else:
                self.builder.start(self.update)
            self.env.set_built(self.builder.dealt())
        self.rollout.load_held(state["held"])
        for name, value in state["rng_numpy"].items():
            self.rngs[name].bit_generator.state = value
        torch.set_rng_state(state["rng_torch"])
        if state["rng_cuda"] is not None and self.device == "cuda":
            torch.cuda.set_rng_state_all(state["rng_cuda"])
        overlap = state.get("overlap")
        if overlap is not None:
            # Taken under `ppo.overlap`, with a window played and not trained on: the playing side is as that window
            # began. Overlapped, it is played again with the weights that played it, and then the end of the update
            # before it; not overlapped, that end comes now and the window is played afresh.
            if self.overlap:
                self.behaviour = (overlap["behaviour"], overlap["played_by"])
                self.pending_tail = overlap["tail"]
            elif overlap["tail"]:
                self.end_update()
        self.log.record("resume", self.update, dict(path=path))
        self.say(f"resumed {path} at update {self.update}")

    def goal_reached(self, until=None):
        """Why the run is done before `run.updates`, or None: `until` (`--until`, which leaves the schedules
        alone), or `run.stop_win_rate` against the target, after at least `run.stop_min_updates` updates and
        never before the first."""
        run = self.cfg.run
        if until is not None and self.update >= until:
            return f"until update {until}"
        target = self.league.target
        if run.stop_win_rate is not None and target is not None and self.update >= max(1, run.stop_min_updates):
            rate = target.win_rate()
            if rate >= run.stop_win_rate:
                return f"win rate {rate:.3f} against the target, the bar is {run.stop_win_rate:g}"
        return None

    def run(self, until=None):
        cfg = self.cfg
        begun = time.perf_counter()
        last_save = begun
        self.say(f"network: {self.net.parameter_count() / 1e6:.2f}M parameters, on {self.device}; {cfg.env.games} games, {cfg.ppo.steps_per_update} steps per update, decks {cfg.env.decks if isinstance(cfg.env.decks, str) else '(listed)'}")
        if self.update == 0 and cfg.eval.every:
            self.evaluate()
        while self.update < cfg.run.updates:
            done = self.goal_reached(until)
            if done:
                # Resumed where it had already stopped: nothing has changed since its checkpoint.
                self.stop_reason = done
                self.say(f"stopping at update {self.update}: {done}")
                break
            before = self.update
            self.one_update()
            # Not if the run stopped while an overlapped run's first window played, before training on it.
            trained = self.update > before
            if trained and cfg.eval.every and self.update % cfg.eval.every == 0:
                self.evaluate()
            minutes = (time.perf_counter() - begun) / 60
            if cfg.run.max_minutes and minutes >= cfg.run.max_minutes:
                self.stop_reason = self.stop_reason or f"{cfg.run.max_minutes} minutes"
            if trained:
                self.stop_reason = self.stop_reason or self.goal_reached(until)
            due = self.update % cfg.run.checkpoint_every == 0 or time.perf_counter() - last_save > cfg.run.checkpoint_minutes * 60
            if due or self.stop_reason or self.update == cfg.run.updates:
                self.save_checkpoint()
                last_save = time.perf_counter()
            if trained and cfg.run.keep_every and self.update % cfg.run.keep_every == 0:
                self.save_checkpoint(f"u{self.update}.pt")
            if self.stop_reason:
                self.say(f"stopping at update {self.update}: {self.stop_reason}")
                break
        self.log.record("end", self.update, dict(reason=self.stop_reason or "updates done", seconds_total=self.seconds, **{k: v for k, v in self.totals.items()}))
        self.log.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", required=True)
    ap.add_argument("--run", default=None, help="the run's name, under runs/ppo/; by default the config's file name")
    ap.add_argument("--dll", default=None)
    ap.add_argument("--resume", nargs="?", const="latest.pt", default=None, help="continue from this checkpoint in the run's folder, latest.pt by default")
    ap.add_argument("--updates", type=int, default=None, help="overrides run.updates")
    ap.add_argument("--max-minutes", type=float, default=None, help="overrides run.max_minutes")
    ap.add_argument("--until", type=int, default=None, help="stop, checkpointing, at this update; unlike --updates the schedules stay as run.updates sets them")
    ap.add_argument("--set", action="append", default=[], metavar="KEY=VALUE", help="a setting over the config's, read as YAML, e.g. league.target=runs/x.pt; again for more")
    args = ap.parse_args()
    cfg = load(args.config, args.set)
    if args.updates is not None:
        cfg.run.updates = cfg.raw["run"]["updates"] = args.updates
    if args.max_minutes is not None:
        cfg.run.max_minutes = cfg.raw["run"]["max_minutes"] = args.max_minutes
    name = args.run or os.path.splitext(os.path.basename(args.config))[0]
    run_dir = os.path.join(REPOSITORY, "runs", "ppo", name)
    latest = os.path.join(run_dir, "latest.pt")
    if args.resume is None and (os.path.exists(latest) or os.path.exists(os.path.join(run_dir, "u0.pt"))):
        raise SystemExit(f"{run_dir} already has a run: pass --resume, or another --run")
    trainer = Trainer(cfg, run_dir, args.dll)
    print(f"run: {run_dir}", flush=True)

    def ask_to_stop(signum, _frame):
        trainer.stop_reason = trainer.stop_reason or f"signal {signum}"
        print("stopping at the end of this update, then a checkpoint; once more to kill", flush=True)
        signal.signal(signum, signal.SIG_DFL)

    signal.signal(signal.SIGINT, ask_to_stop)
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, ask_to_stop)
    signal.signal(signal.SIGTERM, ask_to_stop)
    if hasattr(signal, "SIGUSR1"):
        # The cloud job asks for every thread's stack before it kills a trainer that has stopped writing to its
        # log (cloud/lib.sh, stop_stalled): where it hung, in the job's log.
        faulthandler.register(signal.SIGUSR1, all_threads=True)
    if args.resume is None:
        with open(os.path.join(run_dir, "config.yaml"), "w", encoding="utf-8") as f, open(args.config, encoding="utf-8") as source:
            f.write(source.read())
            if args.set:
                # The checkpoint's `config` has them merged in; this keeps the file readable.
                f.write("\n# And from the command line (--set):\n" + "".join(f"#   {item}\n" for item in args.set))
        trainer.start()
    else:
        trainer.resume(args.resume if os.path.isabs(args.resume) else os.path.join(run_dir, args.resume))
    trainer.run(args.until)
    return 0


if __name__ == "__main__":
    sys.exit(main())
