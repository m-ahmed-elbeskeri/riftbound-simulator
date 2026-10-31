"""Who controls each seat (plan B5): the current network about half the games, snapshots
about half with PFSP, and fixed opponents at low weight.

An **opponent** is anything with `act(ctx, games)` returning a move index for each of
those games. That is all the trainer and the evaluator know of it. `make_fixed` names
them: `uniform`, or any Rust agent (`random`, `greedy`, `benchmark`, a spec).
"""
import os
from types import SimpleNamespace

import numpy as np
import torch

#: The id of the current network in `League` and in a seat's assignment.
LIVE = 0
REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
#: Short names for Rust agents. `benchmark` is what B5's gate has to beat: benchmark-v9's
#: networks with no search (models/benchmark-v9/README.txt).
AGENTS = {"benchmark": "policy@value=models/benchmark-v9/best-value.json;policy=models/benchmark-v9/best-policy.json"}


def play_network(net, obs, games, ctx, greedy=False):
    """A move for each of `games` from a network, batched in chunks. Returns (picks,
    log-probabilities, value logits), NumPy, for the rows in `games`' order. Sampling
    draws from `ctx.rng` on the CPU, so a run repeats on any device."""
    with torch.inference_mode():
        policy, value = net.act_arrays(obs, games, chunk=ctx.chunk, device=ctx.device, amp=ctx.amp)
        logp = torch.log_softmax(policy.float(), 1).cpu().numpy()
        value = value.float().cpu().numpy()
    if greedy:
        picks = logp.argmax(1)
    else:
        # The Gumbel trick: an illegal row stays at -inf, so it is never picked.
        picks = (logp + ctx.rng.gumbel(size=logp.shape)).argmax(1)
    return picks, logp[np.arange(len(picks)), picks], value


class Opponent:
    """Anything that can answer decisions. `ctx` has `env`, `obs` (this step's arrays),
    `rng`, `device`, `amp`, `chunk`. `games` is an index array."""

    name = "opponent"

    def act(self, ctx, games):
        raise NotImplementedError


class UniformOpponent(Opponent):
    """Uniform over all the game's legal moves, including any past the action rows. Not
    the project's random agent, `RustAgent("random")`, which is told to pass less: this
    one ends its turn so often that a game hardly develops, so it is easy to beat."""

    name = "uniform"

    def act(self, ctx, games):
        counts = np.array(ctx.env.move_counts())[games]
        return ctx.rng.integers(0, counts)


class NetworkOpponent(Opponent):
    def __init__(self, net, name, greedy=False):
        self.net = net
        self.name = name
        self.greedy = greedy

    def act(self, ctx, games):
        return play_network(self.net, ctx.obs, games, ctx, self.greedy)[0]


def agent_spec(name):
    """`rb_sim::make_agent`'s spec for a fixed opponent's name, with its model paths made
    absolute, since they would otherwise be read from wherever Python was started. With no
    `value=`, every kind of agent, even `random`, reads `models/value.json`. A missing file
    is refused here because `make_agent` would not refuse it: it plays a hand-tuned model
    instead, or no policy, as the TypeScript does, and a gate would pass against that."""
    head, _, models = AGENTS.get(name, name).partition("@")
    parts = []
    for part in models.split(";") if models else []:
        key, equals, path = part.rpartition("=")
        path = path if os.path.isabs(path) else os.path.join(REPOSITORY, path)
        if not os.path.exists(path):
            raise ValueError(f"agent {name}: no file {path}")
        parts.append(f"{key}{equals}{path}")
    if not any(p.startswith("value=") or "=" not in p for p in parts):
        parts.append("value=" + os.path.join(REPOSITORY, "models", "value.json"))
    return head + "@" + ";".join(parts)


class RustAgent(Opponent):
    """A seat played by a Rust agent, on `rb_py`'s worker threads: anything in `AGENTS`,
    or a `rb_sim::make_agent` spec with paths from the repository's root."""

    def __init__(self, name):
        self.name = name
        self.spec = agent_spec(name)

    def act(self, ctx, games):
        return np.asarray(ctx.env.agent_picks(self.spec, games.tolist()), dtype=np.int64)


def make_fixed(name):
    """A fixed opponent by name."""
    return UniformOpponent() if name == "uniform" else RustAgent(name)


def state_copy(net):
    """The network's weights, on the CPU, sharing nothing with it."""
    return {k: v.detach().cpu().clone() for k, v in net.state_dict().items()}


class Entry:
    def __init__(self, id, kind, name, opponent=None, update=0):
        self.id = id
        self.kind = kind
        self.name = name
        self.opponent = opponent
        self.update = update
        self.retired = False
        # The live network's results against this one, with old ones fading.
        self.wins = 0.0
        self.games = 0.0
        self.total_games = 0
        self.seat_wins = [0.0, 0.0]
        self.seat_games = [0, 0]

    def win_rate(self):
        """With a prior of one win in two games, so nothing unseen reads as certain."""
        return (self.wins + 1.0) / (self.games + 2.0)


class League:
    """Entries are kept by id. `draw` deals a game's seats; `record` is told how it went."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.entries = {LIVE: Entry(LIVE, "live", "live")}
        self.next_id = 1
        # The snapshots new games draw from just now: see `rotate`.
        self.active = []
        for name in cfg.fixed:
            self.add_fixed(name)

    def add_fixed(self, name):
        entry = Entry(self.next_id, "fixed", name, make_fixed(name))
        self.entries[entry.id] = entry
        self.next_id += 1
        return entry

    def add_snapshot(self, net_factory, weights, update, path=None):
        """A frozen copy: `net_factory()` builds a network of this one's shape, and
        `weights` come from `state_copy`, so the live network's training can't reach it."""
        net = net_factory()
        net.load_state_dict(weights)
        net.eval()
        for p in net.parameters():
            p.requires_grad_(False)
        name = f"u{update}"
        entry = Entry(self.next_id, "snapshot", name, NetworkOpponent(net, name), update)
        entry.path = path
        self.entries[entry.id] = entry
        self.next_id += 1
        self._retire_extra()
        return entry

    def _retire_extra(self):
        """Over `max_snapshots`, the one the live network beats most goes, never the newest."""
        active = [e for e in self.entries.values() if e.kind == "snapshot" and not e.retired]
        if len(active) > self.cfg.max_snapshots:
            newest = max(e.update for e in active)
            victim = max((e for e in active if e.update != newest), key=lambda e: e.win_rate())
            victim.retired = True

    def drop_unused(self, assign):
        """Free retired entries no game in progress plays against."""
        in_use = set(np.unique(assign).tolist())
        for entry in list(self.entries.values()):
            if entry.retired and entry.id not in in_use:
                entry.opponent = None
                del self.entries[entry.id]

    def snapshots(self):
        return [e for e in self.entries.values() if e.kind == "snapshot" and not e.retired]

    def fixed(self):
        return [e for e in self.entries.values() if e.kind == "fixed"]

    def pfsp_weights(self, entries):
        """Picked more often the more the current network loses to them (plan B5):
        (1 - win rate)^p."""
        weights = np.array([(1.0 - e.win_rate()) ** self.cfg.pfsp_power for e in entries], dtype=np.float64)
        return weights / weights.sum()

    def rotate(self, rng):
        """Choose by PFSP, without replacement, the few snapshots new games draw from for
        a while. Each network a step has to ask costs a forward pass of its own, about 60 ms
        of fixed cost at any batch on this PC's GPU (port/OBS.md), so one per snapshot in
        the league would take most of a step. Every `rotate_every` updates a new set comes
        in, and games against the last set finish."""
        snapshots = self.snapshots()
        if not snapshots:
            self.active = []
            return
        take = min(self.cfg.active_snapshots, len(snapshots))
        picked = rng.choice(len(snapshots), size=take, replace=False, p=self.pfsp_weights(snapshots))
        self.active = [snapshots[i].id for i in picked.tolist()]

    def draw(self, rng):
        """A new game's controllers: (seat 0's id, seat 1's id)."""
        u = rng.random()
        snapshots = [self.entries[i] for i in self.active if i in self.entries and not self.entries[i].retired]
        fixed = self.fixed()
        opponent = None
        if u >= self.cfg.live_share:
            if u < self.cfg.live_share + self.cfg.snapshot_share:
                if snapshots:
                    opponent = snapshots[rng.choice(len(snapshots), p=self.pfsp_weights(snapshots))]
            elif fixed:
                opponent = fixed[rng.integers(len(fixed))]
        if opponent is None:
            return LIVE, LIVE
        seat = int(rng.integers(2))
        return (LIVE, opponent.id) if seat == 0 else (opponent.id, LIVE)

    def record(self, assign, scores):
        """A finished game: `assign` its controllers, `scores` what each seat scored."""
        for seat in (0, 1):
            if assign[seat] == LIVE and assign[1 - seat] != LIVE:
                entry = self.entries.get(int(assign[1 - seat]))
                if entry is None:
                    continue
                decay = self.cfg.pfsp_decay
                entry.wins = entry.wins * decay + scores[seat]
                entry.games = entry.games * decay + 1.0
                entry.total_games += 1
                entry.seat_wins[seat] += scores[seat]
                entry.seat_games[seat] += 1

    def state_dict(self):
        """Everything but the networks: a snapshot's weights are in its own file."""
        rows = []
        for e in self.entries.values():
            rows.append(dict(id=e.id, kind=e.kind, name=e.name, update=e.update, retired=e.retired, wins=e.wins, games=e.games, total_games=e.total_games, seat_wins=list(e.seat_wins), seat_games=list(e.seat_games), path=getattr(e, "path", None)))
        return dict(rows=rows, next_id=self.next_id, active=list(self.active))

    def load_state_dict(self, state, run_dir, net_factory):
        self.entries = {}
        for row in state["rows"]:
            if row["kind"] == "live":
                entry = Entry(row["id"], "live", "live")
            elif row["kind"] == "fixed":
                entry = Entry(row["id"], "fixed", row["name"], make_fixed(row["name"]))
            else:
                file = os.path.join(run_dir, row["path"])
                if not os.path.exists(file):
                    raise SystemExit(f"the checkpoint's league needs {file}, and it is gone")
                net = net_factory()
                net.load_state_dict(torch.load(file, map_location="cpu", weights_only=True))
                net.eval()
                for p in net.parameters():
                    p.requires_grad_(False)
                entry = Entry(row["id"], "snapshot", row["name"], NetworkOpponent(net, row["name"]), row["update"])
                entry.path = row["path"]
            entry.retired = row["retired"]
            entry.wins, entry.games, entry.total_games = row["wins"], row["games"], row["total_games"]
            entry.seat_wins, entry.seat_games = list(row["seat_wins"]), list(row["seat_games"])
            self.entries[entry.id] = entry
        self.next_id = state["next_id"]
        self.active = list(state["active"])


def context(env, obs, rng, device, amp, chunk):
    return SimpleNamespace(env=env, obs=obs, rng=rng, device=device, amp=amp, chunk=chunk)
