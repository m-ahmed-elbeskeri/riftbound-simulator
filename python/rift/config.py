"""Every setting of the trainer, with plan/PLAN.md B5's table as the defaults.

A config file is YAML naming only what it changes. A key this file does not know is
refused, so a typo can't quietly leave a default in place.
"""
import copy
import re
from types import SimpleNamespace

import yaml

DEFAULTS = {
    "seed": 1,
    # cuda or cpu. `deterministic` (CPU only) makes a run repeat exactly: the resume test.
    "device": "cuda",
    "deterministic": False,
    "torch_threads": 2,
    # A checkpoint whose network a new run starts from, with its own optimizer and league.
    # It needs `net`, `identity` and the same `net` settings as this config.
    "init_from": None,
    "env": {
        "games": 256,
        "threads": 8,
        # pool, exam, proper, random, a list of aliases or deck JSON, or {p1: [...], p2: [...]}.
        "decks": "pool",
        "max_steps": 4000,
        # Play through `MatchEnv` (plan B8): each game opens with a battlefield and a turn order
        # to choose, and `bo3_share` of the episodes are whole best-of-threes, with sideboarding.
        "match": False,
        "bo3_share": 0.25,
        # How each seat draws from a list of decks. `lists`: evenly. `legends`: a Legend evenly,
        # then one of its lists, which weights a list by 1/legendLists. `mix`: the second with
        # chance `mix`. Riven is 16 of the pool's 80, and 53 Legends have one list. `random`: the
        # chance that a seat is dealt a random legal deck instead, so the network sees Riftbound
        # beyond the pool's matchups; 0 deals exactly what it always dealt. `builder`: the share of games
        # with a deck of the learned deck builder in one seat (plan C7b, the `builder` section below); 0 is
        # no builder at all, and the run as it was.
        "deck_sampling": {"mode": "mix", "mix": 0.5, "random": 0.0, "builder": 0.0},
    },
    "net": {
        "preset": "small",
        # Any NetConfig field, on top of the preset.
        "overrides": {},
    },
    "ppo": {
        "steps_per_update": 48,
        # A move with no alternative is taken without the network and is not a row. About
        # 45% of decisions are like that, so this halves both playing and training, and a
        # seat's trajectory is its real choices. The value head never trains on those
        # states, and nothing reads it there.
        "skip_forced": True,
        "gamma": 1.0,
        "lam": 0.95,
        "clip": 0.2,
        # Dual-clip PPO: a row with a negative advantage is held at this x its advantage
        # (`ppo.clipped_policy_rows`). Null is plain PPO, which let a match decision's loss
        # reach 1e25 in b8-2026-11-06 and froze the network.
        "dual_clip": 3.0,
        "epochs": 3,
        "minibatches": 4,
        # Games per forward pass, playing and then training, and a bound on games x tokens
        # per training pass: what holds the GPU's memory down.
        "act_chunk": 1024,
        "chunk": 256,
        "train_tokens": 40000,
        "lr": 3.0e-4,
        "lr_warmup_updates": 10,
        "lr_final": 1.0e-4,
        "entropy": 0.01,
        "entropy_final": 0.001,
        # A penalty on game moves' scores far from their decision's mean: `logit_spread` x the mean over its legal
        # moves of max(0, |score - mean| - `logit_margin`)^2, on the game rows (`ppo.logit_spread_penalty`). The third
        # run's network had moves 68 logits from the mean in 1% of decisions and 260 at most, so a small change of
        # weights swung a rare position's choice by tens of logits, the KL spikes of its log (plan/STATUS.md). Past
        # 15 logits a move is never played, so the penalty leaves play alone, and it keeps every move's gradient,
        # which a cap would flatten. 0, the default, is the trainer as it was.
        "logit_spread": 0.0,
        "logit_margin": 15.0,
        "value_weight": 0.5,
        "grad_clip": 1.0,
        "adam_eps": 1.0e-5,
        # Stop an update's epochs early past this mean KL from the rollout's policy; null never.
        "target_kl": None,
        # Float16 on the GPU, playing and training.
        "amp": True,
        # `loss`: a game with no winner (the move limit, no legal move) scores 0 for both.
        # `draw`: 0.5 for both. See `draw_value`.
        "no_winner": "loss",
        # Play the next window while training on the last, as IMPALA and APPO do (`Trainer.one_update_overlapped`):
        # an actor thread plays with a copy of the network frozen at the window's start, so every row's policy is one
        # update older than the one training on it, and PPO's ratio is the importance ratio against it. False is the
        # trainer as it was, update for update.
        "overlap": False,
        # With `overlap`, what PPO's ratio is clipped against. `behaviour`: the copy that played, so the ratio is the
        # importance ratio. `proximal`: the learner's network as the update starts, each row's advantage weighted by the
        # ratio of that to the one that played (decoupled PPO, `Trainer.clip_at_proximal`, which says why).
        "overlap_clip": "behaviour",
    },
    # Decisions around a game, with `env.match`. A match decision's trajectory is that side's match
    # decisions of the episode, with the match's result at its end.
    "match": {
        # On the policy's loss for a match decision, per decision. They are a few in a hundred.
        "policy_weight": 1.0,
        # The same for one kind of match decision; null is `policy_weight`.
        "policy_weight_by_kind": {"battlefield": None, "order": None, "sideboard": None},
        # How match rows' advantages are normalized in a minibatch: "together", all kinds as one (as it always was),
        # or "by_kind", each kind (sideboard, battlefield, turn order) apart. Together, the sideboard steps' mean
        # (about four rows in five) sets a constant on the other kinds' advantages, which cancels in a policy gradient
        # only on-policy, and match rows train updates after they were played. Not what made the fourth run's turn
        # order go second (plan/STATUS.md): a probe with "by_kind" moved the same way.
        "normalize": "together",
        # An entropy bonus on the match decisions alone, going from `entropy` to `entropy_final` over the run as
        # `ppo.entropy` does (`match_entropy_at`): it keeps their probabilities off 0 and 1, where a small change of
        # weights is a huge ratio. A number, 0 included, takes the match rows out of `ppo.entropy`, which is then the
        # game rows' alone. Null is the trainer as it was: `ppo.entropy` on every row, the match rows' too.
        "entropy": None,
        # Null: `entropy` for the whole run.
        "entropy_final": None,
        # The match value head, the critic of those decisions.
        "value_weight": 0.5,
        # The opponent's-battlefield head, on the battlefield decisions that have an answer.
        "opp_battlefield": 0.1,
        "lam": 0.95,
    },
    "aux": {
        "opp_verb": 0.1,
        "opp_card": 0.1,
        "hidden": 0.2,
        "opp_deck": 0.1,
        # net.cards.side_task(): an effect's cost, type and keywords (plan B3).
        "side_task": 0.05,
    },
    "league": {
        "live_share": 0.5,
        "snapshot_share": 0.45,
        "fixed_share": 0.05,
        # Anything `league.make_fixed` knows: random, uniform, greedy, benchmark, a make_agent spec.
        "fixed": ["random"],
        "snapshot_every": 50,
        "max_snapshots": 16,
        # New games draw from this many snapshots at a time, chosen by PFSP, changed every
        # `rotate_every` updates (`League.rotate`).
        "active_snapshots": 3,
        "rotate_every": 8,
        "pfsp_power": 2.0,
        # The share of old results kept per new one: 0.995 remembers about 200 games.
        "pfsp_decay": 0.995,
        # Exploiters (AlphaStar's main exploiters; `rift.exploit`). In the main run: every network
        # file in `exploiter_dir` joins the league as an `exploiter`, found between updates and drawn
        # from by PFSP, for `exploiter_share` of the games; the shares above split the rest in their
        # proportions. Of the `active_snapshots` networks new games draw from, up to
        # `active_exploiters` are exploiters, so a step runs no more networks than before.
        "exploiter_dir": None,
        "exploiter_share": 0.0,
        "active_exploiters": 1,
        # In an exploiter's own run: a checkpoint whose network is a frozen opponent, for
        # `target_share` of the games (all of them when null and a target is set); the shares above
        # split the rest. Start it from the same network with `init_from`, and stop it with
        # `run.stop_win_rate`.
        "target": None,
        "target_share": None,
    },
    # The deck builder in training (plan C7b, `rift/builder_train.py`), on when `env.deck_sampling.builder` is
    # above 0: its decks are dealt into that share of the games, each scored by its results in self-play games
    # against the field, and the builder learns from the scores by a PPO-style update of its own.
    "builder": {
        # The warm-started builder to begin from: `python -m rift.builder warmstart`'s builder.pt. Copied into
        # the run's folder, so a resume needs nothing outside it. Needed once the share is above 0, unless `found`.
        "init": None,
        # Instead of a learning builder, deal these decks (`rift.deck_finder`'s train-decks.txt, a list of deck files
        # relative to python/, or a folder of them): nothing is scored or learned, the network learns to play them.
        "found": None,
        # Decks dealt at a time; each is dealt to a game with chance share / decks.
        "decks": 16,
        # Counted games (the live network on both sides) before a deck is scored and replaced.
        "min_games": 64,
        # Scored decks per update of the builder.
        "batch": 16,
        "epochs": 4,
        "minibatches": 4,
        # On noise (16 decks scored as 64-game win rates around 0), one update of the warm start at 3e-5 moves it
        # 0.6 nats a deck from where it was, clipping 18% of steps; at 1e-4, 3 nats and 46% (plan/STATUS.md, C7b).
        "lr": 3.0e-5,
        "clip": 0.2,
        # Stop an update's passes once the builder is past 1.5 times this mean KL (k3, a step) from the one that built
        # its decks: a guard, which 3e-5 does not reach on noise. Null never.
        "target_kl": 0.02,
        "entropy": 0.01,
        # On the KL from the warm start, nats a step: what keeps the builder near real decks early.
        "kl": 0.1,
        # On the warm start's own loss, over `bc_lists` tournament lists of the train split an update; 0 never.
        "bc": 0.0,
        "bc_lists": 8,
        "value_weight": 0.5,
        "grad_clip": 1.0,
        # Advantages normalized over each update's steps.
        "normalize": True,
        # The field's results by seat fade by this a game: the score's baseline.
        "field_decay": 0.999,
        # What a deck's score is measured against for learning: "value", the builder's value head at each step, or
        # "legend", the mean score of the decks of its Legend scored before, drawn toward all decks' mean by
        # `legend_prior` decks. A score is always against the whole field; "legend" takes out of the advantage the
        # Legend's own strength, which the builder does not choose (Legends are dealt evenly), and which made most of
        # a score's spread in the third rented run (plan/STATUS.md).
        "baseline": "value",
        "legend_prior": 4,
        # Every game a built deck is dealt to has the live network on both sides (`Trainer.live_for_built`), so all
        # of a deck's games count, not the league's live share of them. False: the league decides, as before.
        "live_only": False,
        # Best decks kept as DeckSpec JSON in the run's builder/best/.
        "best": 8,
    },
    "eval": {
        # Updates between passes; 0 never.
        "every": 25,
        # Deals per deck set per mode; each is played twice, with the seats swapped.
        "deals": 64,
        "deck_sets": ["exam", "proper"],
        "modes": ["greedy", "sampled"],
        "opponents": ["random"],
        "seed": 987654,
        # With `env.match`: deals of the best-of-three gate per deck set; 0 never. Greedy.
        "match_deals": 0,
    },
    "run": {
        "updates": 100,
        # Stop, checkpointing, after this much wall-clock in this process; 0 never.
        "max_minutes": 0,
        "checkpoint_every": 25,
        "checkpoint_minutes": 10,
        # Every this many updates, keep a copy of the checkpoint; 0 never. u0 is always kept.
        "keep_every": 100,
        # Below this much free RAM for this long, checkpoint and stop: a clean stop to
        # resume beats Windows killing the process. 0 never.
        "ram_stop_mb": 150,
        "ram_stop_seconds": 60,
        "log_every": 1,
        # With `league.target`: checkpoint and stop once the live network's win rate against the
        # target (decayed as PFSP's, `league.pfsp_decay`) reaches this, after at least
        # `stop_min_updates` updates. Null never: it stops at `updates` as any run does.
        "stop_win_rate": None,
        "stop_min_updates": 0,
    },
}


def _share(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and 0 <= value <= 1


def _check_league(merged):
    """The exploiter and target settings (`rift.exploit`): what they need of each other."""
    league, run = merged["league"], merged["run"]
    if not _share(league["exploiter_share"]):
        raise ValueError("league.exploiter_share is a share from 0 to 1")
    if league["exploiter_share"] > 0:
        if not league["exploiter_dir"]:
            raise ValueError("league.exploiter_share needs league.exploiter_dir")
        if isinstance(league["active_exploiters"], bool) or not isinstance(league["active_exploiters"], int) or league["active_exploiters"] < 1:
            raise ValueError("league.active_exploiters is a whole number, at least 1")
    if league["target_share"] is not None:
        if not _share(league["target_share"]):
            raise ValueError("league.target_share is a share from 0 to 1")
        if league["target_share"] > 0 and not league["target"]:
            raise ValueError("league.target_share needs league.target")
    if run["stop_win_rate"] is not None:
        if not _share(run["stop_win_rate"]):
            raise ValueError("run.stop_win_rate is a win rate from 0 to 1")
        if not league["target"]:
            raise ValueError("run.stop_win_rate is the win rate against league.target, which is not set")
    if isinstance(run["stop_min_updates"], bool) or not isinstance(run["stop_min_updates"], int) or run["stop_min_updates"] < 0:
        raise ValueError("run.stop_min_updates is a whole number")


def _weight(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and value >= 0


def _check_match(merged):
    """The match decisions' entropy bonus and per-kind weights: null or a number from 0 up."""
    match = merged["match"]
    for key in ("entropy", "entropy_final"):
        if match[key] is not None and not _weight(match[key]):
            raise ValueError(f"match.{key} is null or a number from 0 up")
    if match["entropy_final"] is not None and match["entropy"] is None:
        raise ValueError("match.entropy_final needs match.entropy")
    for kind, value in match["policy_weight_by_kind"].items():
        if value is not None and not _weight(value):
            raise ValueError(f"match.policy_weight_by_kind.{kind} is null or a number from 0 up")


def _whole(value, least):
    return not isinstance(value, bool) and isinstance(value, int) and value >= least


def _check_match_normalize(merged):
    if merged["match"]["normalize"] not in ("together", "by_kind"):
        raise ValueError("match.normalize is together or by_kind")


def _check_builder(merged):
    """The deck builder's share and settings (plan C7b)."""
    share = merged["env"]["deck_sampling"]["builder"]
    if not _share(share):
        raise ValueError("env.deck_sampling.builder is a share from 0 to 1")
    builder = merged["builder"]
    if builder["found"] is not None and not isinstance(builder["found"], str):
        raise ValueError("builder.found is null or a deck list (rift.deck_finder's train-decks.txt)")
    if share > 0 and not isinstance(builder["init"], str) and builder["found"] is None:
        raise ValueError("env.deck_sampling.builder needs builder.init, a warm-started builder (python -m rift.builder warmstart), or builder.found")
    for key in ("decks", "min_games", "batch", "epochs", "minibatches"):
        if not _whole(builder[key], 1):
            raise ValueError(f"builder.{key} is a whole number, at least 1")
    for key in ("bc_lists", "best"):
        if not _whole(builder[key], 0):
            raise ValueError(f"builder.{key} is a whole number")
    for key in ("entropy", "kl", "bc", "value_weight"):
        if not _weight(builder[key]):
            raise ValueError(f"builder.{key} is a number from 0 up")
    for key in ("lr", "clip", "grad_clip"):
        if not _weight(builder[key]) or builder[key] <= 0:
            raise ValueError(f"builder.{key} is a number above 0")
    if builder["target_kl"] is not None and (not _weight(builder["target_kl"]) or builder["target_kl"] <= 0):
        raise ValueError("builder.target_kl is null or a number above 0")
    if not _share(builder["field_decay"]) or builder["field_decay"] <= 0:
        raise ValueError("builder.field_decay is above 0 and at most 1")
    if not isinstance(builder["normalize"], bool):
        raise ValueError("builder.normalize is true or false")
    if builder["baseline"] not in ("value", "legend"):
        raise ValueError(f"builder.baseline is value or legend, not {builder['baseline']!r}")
    if not _weight(builder["legend_prior"]):
        raise ValueError("builder.legend_prior is a number from 0 up")
    if not isinstance(builder["live_only"], bool):
        raise ValueError("builder.live_only is true or false")


def _merge(base, extra, path=""):
    out = copy.deepcopy(base)
    for key, value in (extra or {}).items():
        if key not in out:
            raise ValueError(f"unknown setting {path}{key}")
        if isinstance(out[key], dict) and path + key != "net.overrides":
            if not isinstance(value, dict):
                raise ValueError(f"{path}{key} is a section")
            out[key] = _merge(out[key], value, path + key + ".")
        else:
            out[key] = value
    return out


def _namespace(value, path=""):
    if isinstance(value, dict) and path not in ("net.overrides", "env.decks"):
        return SimpleNamespace(**{k: _namespace(v, f"{path}.{k}" if path else k) for k, v in value.items()})
    return value


def from_dict(raw):
    """The settings: `raw` over the defaults, read as attributes."""
    merged = _merge(DEFAULTS, raw)
    if merged["ppo"]["no_winner"] not in ("loss", "draw"):
        raise ValueError("ppo.no_winner is loss or draw")
    if merged["ppo"]["overlap_clip"] not in ("behaviour", "proximal"):
        raise ValueError("ppo.overlap_clip is behaviour or proximal")
    for key in ("logit_spread", "logit_margin"):
        if not _weight(merged["ppo"][key]):
            raise ValueError(f"ppo.{key} is a number from 0 up")
    if merged["env"]["deck_sampling"]["mode"] not in ("lists", "legends", "mix"):
        raise ValueError("env.deck_sampling.mode is lists, legends or mix")
    share = merged["env"]["deck_sampling"]["random"]
    if isinstance(share, bool) or not isinstance(share, (int, float)) or not 0 <= share <= 1:
        raise ValueError("env.deck_sampling.random is a share from 0 to 1")
    _check_league(merged)
    _check_match(merged)
    _check_match_normalize(merged)
    _check_builder(merged)
    cfg = _namespace(merged)
    cfg.raw = merged
    return cfg


#: A number with an exponent and no dot, such as `3e-4`, which YAML 1.2 reads as a number and PyYAML as a string.
EXPONENT = re.compile(r"[-+]?(\d+\.?\d*|\.\d+)[eE][-+]?\d+")


def apply_sets(raw, sets):
    """`raw` with each `key.path=value` of `sets` written in, the value read as YAML: what
    `rift.train --set` does. A key that is not a setting is refused later, by `from_dict`."""
    raw = copy.deepcopy(raw or {})
    for item in sets:
        key, equals, text = item.partition("=")
        if not equals or not key:
            raise ValueError(f"--set takes key.path=value, not {item!r}")
        *sections, last = key.split(".")
        place = raw
        for section in sections:
            place = place.setdefault(section, {})
            if not isinstance(place, dict):
                raise ValueError(f"{key}: {section} is not a section")
        value = yaml.safe_load(text)
        if isinstance(value, str) and EXPONENT.fullmatch(value):
            # PyYAML reads YAML 1.1, where `3e-4` is a string and `3.0e-4` the number. Nothing checked the
            # type, so `--set ppo.lr=3e-4` would have failed the trainer at its first update; it means the number.
            value = float(value)
        place[last] = value
    return raw


def load(path, sets=()):
    with open(path, encoding="utf-8") as f:
        return from_dict(apply_sets(yaml.safe_load(f), sets))


def draw_value(no_winner):
    """What a game with no winner scores for each seat. The plan allows 0.5 or a loss
    for both, "so stalling never pays". **The default is a loss**, because a draw does
    pay a seat that is behind: a losing position is worth about 0, a stalled one 0.5.
    At 0 a stall is worth exactly what losing is, and always less than winning."""
    return 0.5 if no_winner == "draw" else 0.0


def lr_at(ppo, update, total):
    """Warm up linearly over the first updates, then decay linearly to `lr_final`."""
    if update < ppo.lr_warmup_updates:
        return ppo.lr * (update + 1) / ppo.lr_warmup_updates
    span = max(1, total - ppo.lr_warmup_updates)
    done = min(1.0, (update - ppo.lr_warmup_updates) / span)
    return ppo.lr + (ppo.lr_final - ppo.lr) * done


def entropy_at(ppo, update, total):
    """Linear from `entropy` to `entropy_final` over the run."""
    return ppo.entropy + (ppo.entropy_final - ppo.entropy) * min(1.0, update / max(1, total))


def match_entropy_at(match, update, total):
    """The match decisions' own entropy weight (`match.entropy`), linear to `match.entropy_final` over the run as
    `entropy_at`, or None when they share `ppo.entropy`'s."""
    if match.entropy is None:
        return None
    final = match.entropy if match.entropy_final is None else match.entropy_final
    return match.entropy + (final - match.entropy) * min(1.0, update / max(1, total))


#: `MatchEnv`'s `kind` of each match decision (port/OBS.md, "Between games"); 0 is a game decision.
MATCH_KINDS = {"sideboard": 1, "battlefield": 2, "order": 3}


def match_kind_weights(match):
    """`match.policy_weight_by_kind` as each kind's weight on its policy loss, indexed by `kind` (0 unused), or None
    when no kind overrides `match.policy_weight`, which then weighs them all as it always did."""
    by_kind = vars(match.policy_weight_by_kind)
    if all(value is None for value in by_kind.values()):
        return None
    weights = [0.0] * (max(MATCH_KINDS.values()) + 1)
    for name, kind in MATCH_KINDS.items():
        weights[kind] = match.policy_weight if by_kind[name] is None else float(by_kind[name])
    return weights
