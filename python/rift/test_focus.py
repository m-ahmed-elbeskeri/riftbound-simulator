from rift import focus


def test_lift_is_the_gain_above_the_control():
    results = {"a": {"diff": 0.12}, "b": {"diff": 0.02}, "c": {"diff": 0.025}}
    got = focus.lifts(results, "c")
    assert set(got) == {"a", "b"}
    assert abs(got["a"] - 9.5) < 1e-9 and abs(got["b"] + 0.5) < 1e-9


def test_copies():
    assert focus.copies(-1.0, 2.5) == 0
    assert focus.copies(0.4, 2.5) == 1
    assert focus.copies(9.7, 2.5) == 4


def test_writes_the_list(tmp_path):
    import json
    for name, diff in (("a", 0.12), ("b", 0.0), ("c", 0.025)):
        (tmp_path / f"{name}.json").write_text(json.dumps({"diff": diff, "base": 0.5}))
    out = tmp_path / "decks.txt"
    lines = focus.main(["--results", str(tmp_path), "--control", "c", "--decks", "a=../x.json", "b=../y.json", "--out", str(out)])
    assert lines == ["../x.json"] * 4
    assert out.read_text() == "../x.json\n" * 4
