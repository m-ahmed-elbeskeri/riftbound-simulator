"""The network's own checks, on real observations:

    python -m rift.check --dll <target dir>/<profile>/rb_py.dll [--device cuda]

Run from `python/`. Prints what it checked; any failure stops it with a traceback.
"""
import argparse

import numpy as np
import torch

from .env import load_rb_py, observation_tensors
from .net import COPY_CLASSES, NetConfig, RiftNet


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dll", default=None)
    ap.add_argument("--device", default="cpu")
    args = ap.parse_args()
    rb_py = load_rb_py(args.dll)
    schema = rb_py.obs_schema()
    table = rb_py.card_table()
    device = args.device
    print(f"schema: {len(schema['tables'])} tables, {len(schema['effect_vocab'])} effect tokens, {table['stats'].shape[0]} cards")

    # Sizes in the plan's range, and the small one for this PC.
    for name in ["small", "default", "large"]:
        count = RiftNet(schema, table, NetConfig.preset(name)).parameter_count()
        print(f"preset {name}: {count / 1e6:.2f}M parameters")
    assert RiftNet(schema, table, NetConfig.preset("default")).parameter_count() >= 5e6

    torch.manual_seed(1)
    net = RiftNet(schema, table, NetConfig.preset("small")).to(device).eval()
    env = rb_py.VecEnv(24, seed=5, decks="pool", threads=4)
    for _ in range(40):
        env.step_random()
    obs = env.observe()
    t = observation_tensors(obs, device)
    with torch.no_grad():
        out = net(t, heads="all")
    n_cards = table["stats"].shape[0]
    rows = t["action_mask"].sum(1)
    assert out["policy"].shape[0] == 24 and out["policy"].shape[1] == rows.max().item()
    assert torch.isfinite(out["value"]).all()
    legal = t["action_mask"][:, : out["policy"].shape[1]]
    assert torch.isneginf(out["policy"][~legal]).all(), "an illegal action has a score"
    assert torch.isfinite(out["policy"][legal]).all(), "a legal action has no score"
    assert out["match_value"].shape == (24,)
    assert out["opp_next_verb"].shape == (24, len(schema["verbs"]))
    assert out["opp_next_card"].shape == (24, n_cards)
    assert out["hidden"].shape == (24, t["hidden_mask"].sum(1).max().item(), n_cards)
    assert out["opp_deck"].shape == (24, n_cards, COPY_CLASSES)
    assert out["opp_battlefield"].shape == (24, n_cards)
    print("seven heads: right shapes, finite where they should be, illegal actions -inf")

    # A battlefield guess only ever names battlefields.
    probabilities = torch.softmax(out["opp_battlefield"], 1)
    assert torch.allclose(probabilities.sum(1), torch.ones(24, device=device))
    assert (probabilities[:, ~net.battlefield_rows] == 0).all()

    # Cutting a table to the rows in use must not change an answer: game by game
    # in a smaller batch (with fewer padded rows) gives the same scores.
    with torch.no_grad():
        full = net(t, heads="policy_value")
        for g in [0, 7, 23]:
            one = observation_tensors(obs, device, np.array([g]))
            alone = net(one, heads="policy_value")
            n = int(rows[g].item())
            assert torch.allclose(alone["policy"][0, :n], full["policy"][g, :n], atol=2e-3, rtol=1e-3), f"game {g}"
            assert torch.allclose(alone["value"][0], full["value"][g], atol=2e-3, rtol=1e-3)
    print("padding changes nothing: a game scores the same alone as in a batch")
    with torch.no_grad():
        chunked, chunked_value = net.act(t, chunk=5)
    assert torch.allclose(chunked[legal], full["policy"][legal], atol=2e-3, rtol=1e-3) and torch.isneginf(chunked[~legal]).all()
    assert torch.allclose(chunked_value, full["value"], atol=2e-3, rtol=1e-3)
    print("act: chunks of games of a size give the same scores as one pass")

    # The observation's tables that the match layer fills are absent, and filling them changes the answer.
    assert not t["match_mask"].any() and not t["sideboard_mask"].any() and not t["seen_mask"].any()
    filled = {k: v.clone() for k, v in t.items()}
    filled["match_mask"][:, 0] = True
    filled["match"][:, 0, 0] = 2
    with torch.no_grad():
        moved = net(filled, heads="policy_value")
    assert not torch.allclose(moved["value"], full["value"]), "the match token reaches the network"
    print("match, sideboard and seen-before are absent-masked, and read once filled")
    # A battlefield they have shown and can no longer present (R488.5) is out of the guess, and only that.
    columns = schema["tables"]["match"]["columns"]
    battlefields = net.battlefield_rows.nonzero().squeeze(1)[:2]
    filled["match"][:, 0, columns.index("opp_bf0")] = battlefields[0]
    filled["match"][:, 0, columns.index("opp_bf1")] = battlefields[1]
    filled["match"][:, 0, columns.index("opp_bf_legal")] = 2
    with torch.no_grad():
        named = net(filled, heads="all")["opp_battlefield"]
    assert torch.isinf(named[:, battlefields[0]]).all() and torch.isfinite(named[:, battlefields[1]]).all()
    assert torch.isfinite(named).sum(1).eq(int(net.battlefield_rows.sum()) - 1).all()
    print("the opponent's battlefield guess leaves out only what they have shown and can no longer present")

    # The cached card vectors are the card encoder's answer.
    cached = net.cards.table_vectors()
    rows_some = torch.tensor([0, 3, 100, n_cards - 1], device=device)
    with torch.no_grad():
        assert torch.allclose(net.cards.encode(rows_some), cached[rows_some], atol=2e-3)
    print("card vectors are cached per card")

    # Name dropout: while training, a hidden name changes the card's vector; never in eval.
    net.train()
    net.cfg.name_dropout = 1.0
    with torch.no_grad():
        hidden_name = net.cards.encode(rows_some)
    net.eval()
    net.cfg.name_dropout = 0.15
    with torch.no_grad():
        shown = net.cards.encode(rows_some)
    assert not torch.allclose(hidden_name, shown)
    print("name dropout replaces the name embedding while training")

    # Everything is trainable end to end: every parameter gets a gradient from all heads and the side task.
    net.train()
    net.zero_grad()
    out = net(t, heads="all")
    side, parts = net.cards.side_task()
    logp = torch.log_softmax(out["policy"], 1)
    picked = logp[legal].sum()
    aux = out["value"].sum() + out["match_value"].sum() + out["opp_next_verb"].sum() + out["opp_next_card"].sum() + out["hidden"].sum() + out["opp_deck"].sum() + out["opp_battlefield"].masked_fill(torch.isinf(out["opp_battlefield"]), 0).sum()
    (picked * 1e-3 + aux * 1e-3 + side).backward()
    missing = [n for n, p in net.named_parameters() if p.grad is None or not torch.isfinite(p.grad).all()]
    print(f"side task losses: { {k: round(v.item(), 3) for k, v in parts.items()} }")
    allowed_missing = ("readers.match", "readers.sideboard", "readers.seen", "readers.ability", "readers.gained", "cards.unknown_name", "effect_proj", "side_done_bias")
    bad = [n for n in missing if not n.startswith(allowed_missing)]
    assert not bad, f"parameters with no gradient: {bad}"
    print(f"backward: all parameters get a gradient (absent tables aside: {len(missing)} of {len(list(net.parameters()))})")

    # The training labels line up with the rows they label, and stay out of the observation.
    labels = env.labels()
    assert set(labels) == {"hidden_truth", "opp_deck", "last_move"}
    assert not set(labels) & set(obs), "labels are never network inputs"
    present = obs["hidden_mask"]
    assert ((labels["hidden_truth"] != 0) == present).all(), "one label per hidden row"
    copies = labels["opp_deck"][:, :, 1].sum(1)
    assert (copies == 40).all(), "the opponent's whole list, for the decklist head"
    assert (labels["last_move"][:, 0] > 0).all()
    print("labels: one per hidden row, the whole opposing list, each game's last move")

    # After-state: the same network with where each move leads in view (rift/after.py).
    torch.manual_seed(1)
    cfg_after = NetConfig.preset("small")
    cfg_after.after_state = True
    net_after = RiftNet(schema, table, cfg_after).to(device).eval()
    env_after = rb_py.VecEnv(24, seed=5, decks="pool", threads=4, after=True)
    for _ in range(40):
        env_after.step_random()
    obs_after = env_after.observe()
    t_after = observation_tensors(obs_after, device)
    with torch.no_grad():
        scored = net_after(t_after, heads="policy_value")["policy"]
        one_game = net_after(observation_tensors(obs_after, device, np.array([3])), heads="policy_value")["policy"]
    n_after = int(t_after["action_mask"][3].sum().item())
    assert torch.allclose(one_game[0, :n_after], scored[3, :n_after], atol=2e-3, rtol=1e-3)
    print(f"after-state: {net_after.parameter_count() / 1e6:.2f}M parameters, scores a game the same alone as in a batch")

    # Sampling: a move chosen from the policy is always legal, and env takes it.
    net.eval()
    with torch.no_grad():
        policy = net(t, heads="policy_value")["policy"]
    choice = torch.distributions.Categorical(logits=policy).sample()
    assert legal.gather(1, choice.unsqueeze(1)).all()
    env.step(choice.cpu().tolist())
    print("sampled moves are legal, and the environment takes them")
    print("ok")


if __name__ == "__main__":
    main()
