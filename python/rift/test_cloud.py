"""The cloud job: its watcher (`rift.cloud.watch`), when it stops a run and what it reports, and the job itself
(`cloud/pipeline.sh` and `cloud/lib.sh`), run whole in a folder of its own with stub commands in place of the
trainer, the GPU and flock: the crash rule, the GPU wait, the stall watchdog, an OOM kill, the restart file and
the exploiters' own settings.

    cd python
    python -m unittest rift.test_cloud

The job's tests need bash: Git's on Windows (RB_BASH names another), and are skipped without one.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

from .cloud import watch

REPOSITORY = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CLOUD = os.path.join(REPOSITORY, "python", "rift", "cloud")
DLL = os.environ.get("RB_PY_DLL")


def update(n, **values):
    return dict(type="update", update=n, time=1000.0 + 60 * n, grad_norm=0.8, loss_scale=65536.0, **values)


class Verdict(unittest.TestCase):
    def test_a_healthy_run_goes_on(self):
        rows = [update(n) for n in range(30)]
        self.assertEqual(watch.verdict(rows, started=0, hours=24, now=3600), ("go", ""))

    def test_the_budget_stops_it(self):
        decision, why = watch.verdict([update(1)], started=0, hours=2, now=2 * 3600)
        self.assertEqual(decision, "stop")
        self.assertIn("2-hour", why)

    def test_a_run_going_bad_stops_it_but_one_bad_update_does_not(self):
        rows = [update(n) for n in range(20)] + [update(20, skipped_steps=3)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")
        rows += [update(21 + n, loss_scale_floored=1) for n in range(watch.BAD_UPDATES - 1)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "stop")

    def test_a_frozen_network_stops_it(self):
        # b8-2026-11-06: about 0.6 at first, 0.001 once the loss scale had collapsed.
        rows = [update(n) for n in range(watch.EARLY)] + [dict(update(watch.EARLY + n), grad_norm=0.001) for n in range(watch.RECENT)]
        decision, why = watch.verdict(rows, started=0, hours=None, now=1)
        self.assertEqual(decision, "stop")
        self.assertIn("stopped learning", why)
        rows[-1]["grad_norm"] = 0.5
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")

    def test_trouble_long_ago_does_not_count(self):
        rows = [update(n, nonfinite_chunks=2) for n in range(10)] + [update(10 + n) for n in range(watch.RECENT)]
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=1)[0], "go")

    def test_a_trainer_that_writes_nothing_has_stalled(self):
        # 2026-11-09: update 32 at 02:33, then nothing until the kernel killed it at 05:47.
        rows = [update(n) for n in range(33)]
        last = rows[-1]["time"]
        self.assertEqual(watch.verdict(rows, started=0, hours=24, now=last + 59 * 60, launched=0, stall_minutes=60)[0], "go")
        decision, why = watch.verdict(rows, started=0, hours=24, now=last + 61 * 60, launched=0, stall_minutes=60)
        self.assertEqual(decision, "stall")
        self.assertIn("61.0 minutes", why)
        # Counted from the start when that is later: a resumed trainer has not written yet.
        self.assertEqual(watch.verdict(rows, started=0, hours=24, now=last + 61 * 60, launched=last + 30 * 60, stall_minutes=60)[0], "go")
        self.assertEqual(watch.verdict([], started=0, hours=24, now=61 * 60, launched=0, stall_minutes=60)[0], "stall")
        # Off: 0 or no start time. And a stall comes before the budget, which a stalled trainer could not answer.
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=last + 600 * 60, launched=0, stall_minutes=0)[0], "go")
        self.assertEqual(watch.verdict(rows, started=0, hours=None, now=last + 600 * 60, stall_minutes=60)[0], "go")
        self.assertEqual(watch.verdict(rows, started=0, hours=1, now=last + 61 * 60, launched=0, stall_minutes=60)[0], "stall")

    def test_reached_is_the_newest_update(self):
        self.assertEqual(watch.reached([]), 0)
        # A resume from the checkpoint at 30 replays 31 and 32: still 32.
        rows = [update(n) for n in range(1, 33)] + [dict(type="resume", update=30, time=0)] + [update(31), update(32)]
        self.assertEqual(watch.reached(rows), 32)
        self.assertEqual(watch.reached(rows + [update(33), dict(type="eval", update=40, time=0)]), 33)

    def test_on_the_command_line(self):
        with tempfile.TemporaryDirectory() as folder:
            with open(os.path.join(folder, "log.jsonl"), "w", encoding="utf-8") as f:
                f.write("".join(json.dumps(dict(update(n), time=time.time() - 3600)) + "\n" for n in range(1, 4)))
            for argv, code, text in (
                (["reached", folder], 0, "3"),
                (["verdict", folder, "--started", str(time.time()), "--hours", "24"], 0, "go"),
                (["verdict", folder, "--started", str(time.time()), "--hours", "24", "--launched", str(time.time() - 7200), "--stall-minutes", "30"], 4, "stall: "),
            ):
                out = subprocess.run([sys.executable, "-m", "rift.cloud.watch", *argv], capture_output=True, text=True, cwd=os.path.join(REPOSITORY, "python"))
                self.assertEqual(out.returncode, code, out.stderr)
                self.assertTrue(out.stdout.startswith(text), out.stdout)


class Summary(unittest.TestCase):
    def test_it_lists_the_evaluations_and_the_pace(self):
        rows = [update(n) for n in range(12)]
        rows.append(dict(type="eval", update=10, benchmark_proper_greedy_win_rate=0.6, benchmark_proper_greedy_ci_low=0.55, benchmark_proper_greedy_ci_high=0.65))
        text = watch.summary(rows, started=0, now=7200)
        self.assertIn("Update 11", text)
        self.assertIn("2.0 hours", text)
        self.assertIn("1.0 minutes an update", text)
        self.assertIn("| 10 | 60.0% (55.0% to 65.0%) |  |", text)

    def test_the_league_loops_exploiters(self):
        rows = [update(n) for n in range(3)]
        rows[-1]["league_x-r1_win_rate"] = 0.42
        rounds = [dict(round=1, main_update=50, name="x-r1", updates=23, target_win_rate=0.651, reason="win rate 0.651 against the target, the bar is 0.65"), dict(round=2, main_update=100, name="x-r2", updates=50, target_win_rate=None, reason="updates done")]
        text = watch.summary(rows, league=rounds)
        self.assertIn("## Exploiters", text)
        self.assertIn("| x-r1 | 50 | 23 | 65.1% | win rate 0.651 against the target, the bar is 0.65 | 42.0% |", text)
        self.assertIn("| x-r2 | 100 | 50 | n/a | updates done | not played yet |", text)
        self.assertNotIn("Exploiters", watch.summary(rows), "nothing without the league loop")
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "league.jsonl")
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps(rounds[0]) + "\n" + '{"round": 2, "na')
            self.assertEqual(watch.read_league(path), rounds[:1])

    def test_the_match_decisions_health_and_gate(self):
        rows = [update(n, approx_kl=0.01, match_approx_kl=2.0 + n, match_entropy_order=0.5, match_log_ratio_max=30.0) for n in range(12)]
        rows[-1]["match_approx_kl"] = 4.85e8
        rows.append(dict(type="eval", update=10, gate_proper_win_rate=0.55, gate_proper_ci_low=0.5, gate_proper_ci_high=0.6, gate_exam_win_rate=0.52, gate_exam_ci_low=0.47, gate_exam_ci_high=0.57))
        text = watch.summary(rows, started=0, now=7200)
        self.assertIn("## Match decisions", text)
        self.assertIn("| KL, game rows | 0.0100 | 0.0100 |", text)
        self.assertIn("| KL, match rows | 4.85e+08 |", text)
        self.assertIn("| Entropy, turn order | 0.500 | 0.500 |", text)
        self.assertNotIn("sideboard", text, "only what the log has")
        self.assertIn("| 10 | 55.0% (50.0% to 60.0%) | 52.0% (47.0% to 57.0%) |", text)
        # A run without match decisions, or a log from before the split, has no such section unless it has a field.
        self.assertNotIn("Match decisions", watch.summary([update(n, approx_kl=0.01) for n in range(3)]))
        older = watch.summary([update(n, match_clip_fraction=0.1, match_log_ratio_max=250.0) for n in range(3)])
        self.assertIn("| Largest log-ratio | 250.0 | 250.0 |", older)

    def test_an_empty_or_cut_log(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(watch.read_log(folder), [])
            with open(os.path.join(folder, "log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps(update(0)) + "\n" + '{"type": "upd')
            self.assertEqual(len(watch.read_log(folder)), 1)
        self.assertIn("No update yet", watch.summary([]))


class Memory(unittest.TestCase):
    """What each update logs for finding a kill for memory (`train.Trainer.report`)."""

    def test_the_containers_count_and_the_process_peak(self):
        import psutil

        from . import train

        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(train.container_memory(folder), {})
            for name, value in (("memory.current", 3 * train.MB), ("memory.peak", 5 * train.MB)):
                with open(os.path.join(folder, name), "w", encoding="ascii") as f:
                    f.write(f"{value}\n")
            self.assertEqual(train.container_memory(folder), dict(cgroup_mb=3.0, cgroup_peak_mb=5.0))
        memory = psutil.Process().memory_info()
        self.assertGreaterEqual(train.peak_rss_mb(memory), memory.rss / train.MB * 0.99)

    @unittest.skipUnless(DLL, "needs RB_PY_DLL")
    def test_an_update_logs_them(self):
        from .test_overlap import last_update
        from .test_ppo import trainer_at

        with tempfile.TemporaryDirectory() as folder:
            trainer = trainer_at(folder)
            trainer.start()
            trainer.one_update()
            trainer.log.close()
            record = last_update(folder)
        self.assertGreaterEqual(record["ram_peak_mb"], record["ram_process_mb"] * 0.99)


def find_bash():
    """A bash for the job's scripts: RB_BASH, else Git's on Windows (System32's starts WSL), else the system's."""
    found = [os.environ.get("RB_BASH")]
    if os.name == "nt":
        git = shutil.which("git")
        folder = os.path.dirname(git) if git else None
        for _ in range(3):
            if folder:
                folder = os.path.dirname(folder)
                found += [os.path.join(folder, "bin", "bash.exe"), os.path.join(folder, "usr", "bin", "bash.exe")]
        found.append(r"C:\Program Files\Git\bin\bash.exe")
    else:
        found.append(shutil.which("bash"))
    for bash in found:
        if bash and os.path.exists(bash):
            try:
                if subprocess.run([bash, "-c", "echo ok"], capture_output=True, text=True, timeout=60).stdout.strip() == "ok":
                    return bash
            except (OSError, subprocess.SubprocessError):
                continue
    return None


BASH = find_bash()

#: `python`, as the job calls it: the trainer, the network copies, the final evaluation and the GPU probe are
#: stand-ins; the watcher and `rift.exploit`'s other commands are the real ones.
PYTHON_STUB = r"""#!/usr/bin/env bash
case "$1 ${2:-}" in
    "-m rift.train") shift 2; exec bash "$STUBS/fake-train.sh" "$@" ;;
    "-m rift.exploit") if [ "$3" = export ]; then cp "$4" "$5" && echo "$5: copied"; exit; fi ;;
    "-m rift.evaluate") echo "evaluate ${*:3}" >> "$STUBS/calls.txt"; exit 0 ;;
    "-c "*torch.cuda.init*)
        # The next line of $STUBS/gpu, ok or fail; ok once they run out.
        n=$(( $(cat "$STUBS/probes" 2>/dev/null || echo 0) + 1 ))
        echo "$n" > "$STUBS/probes"
        [ "$(sed -n "${n}p" "$STUBS/gpu" 2>/dev/null)" = fail ] || exit 0
        echo "RuntimeError: CUDA driver initialization failed, you might not have a CUDA gpu."
        exit 1 ;;
esac
exec "$REAL_PYTHON" "$@"
"""

#: `python -m rift.train`: each start does what the next line of $STUBS/plan says.
#:   updates=N  writes N update rows, numbered on from where the last start got to, or from `from`
#:   from=N     as a resume from a checkpoint at N would: the rows after it are written again
#:   end=WHY    an end row, as the trainer writes when it stops by itself
#:   out=TEXT   printed, as a traceback would be
#:   restart=1  leaves the job's restart file, as someone changing its settings would
#:   oom=1      counts an OOM kill in the fake cgroup and dies of SIGKILL
#:   stall=1    writes nothing more until killed; SIGUSR1 prints "fake stacks", as faulthandler would
#:   exit=N     its exit status
FAKE_TRAIN = r"""args="$*" run=""
while [ $# -gt 0 ]; do case "$1" in --run) run=$2; shift 2 ;; *) shift ;; esac; done
echo "train $args" >> "$STUBS/calls.txt"
n=$(( $(cat "$STUBS/starts" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$STUBS/starts"
updates=0 from="" end="" out="" restart="" oom="" stall="" exit=0
eval "$(sed -n "${n}p" "$STUBS/plan")"
dir="runs/ppo/$run"
mkdir -p "$dir"
at=${from:-$(cat "$dir/at" 2>/dev/null || echo 0)}
for _ in $(seq 1 "$updates"); do
    at=$((at + 1))
    echo "{\"type\": \"update\", \"update\": $at, \"time\": $(date +%s)}" >> "$dir/log.jsonl"
done
echo "$at" > "$dir/at"
touch "$dir/latest.pt"
[ -z "$out" ] || echo "$out"
[ -z "$end" ] || echo "{\"type\": \"end\", \"update\": $at, \"time\": $(date +%s), \"reason\": \"$end\"}" >> "$dir/log.jsonl"
[ -z "$restart" ] || touch runs/cloud-job/restart
if [ -n "$oom" ]; then
    awk '$1 == "oom_kill" { $2 = $2 + 1 } { print }' cgroup/memory.events > cgroup/events.new && mv cgroup/events.new cgroup/memory.events
    kill -KILL $$
fi
if [ -n "$stall" ]; then
    trap 'echo "fake stacks"' USR1
    while :; do sleep 0.2; done
fi
exit "$exit"
"""

#: Short timings, no GPU probe unless a test asks, a fake cgroup, and the job's settings after them.
SETTINGS = """HOURS=1 RUN=t CONFIG=c.yaml WARM_START=0 GPU_TRIES=0
POLL_SECONDS=1 RETRY_SECONDS=0 CUDA_RETRY_SECONDS=1 GPU_WAIT_SECONDS=0 DUMP_SECONDS=1 CGROUP="$PWD/cgroup"
"""

CGROUP_FILES = {
    "memory.current": f"{1024 * 2**20}\n",
    "memory.peak": f"{2048 * 2**20}\n",
    "memory.max": "183609851904\n",
    "memory.events": "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n",
    "memory.stat": f"anon {1000 * 2**20}\nfile {50 * 2**20}\nkernel {2**20}\nshmem 0\n",
}


@unittest.skipUnless(BASH, "needs bash")
class Job(unittest.TestCase):
    """`pipeline.sh` from start to end, setup and the warm start done, in a folder of its own."""

    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="rb-cloud-job-")
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        os.makedirs(os.path.join(self.root, "python", "rift", "cloud"))
        for name in ("pipeline.sh", "lib.sh"):
            shutil.copy(os.path.join(CLOUD, name), os.path.join(self.root, "python", "rift", "cloud", name))
        self.stubs = os.path.join(self.root, "stubs")
        os.makedirs(self.stubs)
        os.makedirs(os.path.join(self.root, "runs", "cloud-job"))
        os.makedirs(os.path.join(self.root, "cgroup"))
        files = {
            "stubs/python": PYTHON_STUB,
            "stubs/fake-train.sh": FAKE_TRAIN,
            "stubs/flock": "#!/usr/bin/env bash\nexit 0\n",
            "stubs/nvidia-smi": "#!/usr/bin/env bash\necho 'a fake GPU, 0 MiB, 32607 MiB'\n",
            "runs/cloud-env.sh": "",
            "runs/cloud-job/setup.done": "",
            **{f"cgroup/{name}": text for name, text in CGROUP_FILES.items()},
        }
        for name, text in files.items():
            with open(os.path.join(self.root, name), "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            if name.startswith("stubs/"):
                os.chmod(os.path.join(self.root, name), 0o755)

    def path(self, *names):
        return os.path.join(self.root, *names)

    def read(self, *names):
        with open(self.path(*names), encoding="utf-8") as f:
            return f.read()

    def job(self, plan, settings="", gpu=()):
        """Runs the job with these trainer starts (FAKE_TRAIN) and settings; its exit status and log."""
        with open(self.path("stubs", "plan"), "w", encoding="utf-8", newline="\n") as f:
            f.write("".join(line + "\n" for line in plan))
        with open(self.path("stubs", "gpu"), "w", encoding="utf-8", newline="\n") as f:
            f.write("".join(line + "\n" for line in gpu))
        with open(self.path("runs", "cloud-job", "settings.sh"), "w", encoding="utf-8", newline="\n") as f:
            f.write(SETTINGS + settings + "\n")
        env = dict(os.environ, STUBS=self.stubs.replace("\\", "/"), REAL_PYTHON=sys.executable.replace("\\", "/"), PYTHONPATH=os.path.join(REPOSITORY, "python"))
        env["PATH"] = self.stubs + os.pathsep + env["PATH"]
        out = subprocess.run([BASH, "python/rift/cloud/pipeline.sh"], cwd=self.root, env=env, capture_output=True, text=True, timeout=300)
        return out.returncode, self.read("runs", "cloud-job", "log.txt")

    def starts(self):
        with open(self.path("stubs", "calls.txt"), encoding="utf-8") as f:
            return [line.split(" ", 1)[1] for line in f.read().splitlines() if line.startswith("train ")]

    def assertFinished(self, code, log):
        self.assertEqual(code, 0, log)
        self.assertIn("== finished", log)
        self.assertTrue(os.path.exists(self.path("runs", "cloud-job", "ppo.done")))

    def test_the_scripts_parse(self):
        for name in ("pipeline.sh", "lib.sh"):
            out = subprocess.run([BASH, "-n", os.path.join(CLOUD, name).replace("\\", "/")], capture_output=True, text=True)
            self.assertEqual(out.returncode, 0, out.stderr)

    def test_a_crash_after_new_updates_starts_the_count_again(self):
        # Three crashes with CRASH_LIMIT 2: the old rule, three in all, would have stopped at the second.
        code, log = self.job(["updates=3 exit=1", "updates=3 exit=1", "updates=3 exit=1", "updates=2 end='max minutes'"], "CRASH_LIMIT=2")
        self.assertFinished(code, log)
        self.assertEqual(log.count("so the count starts again: crash 1 of CRASH_LIMIT 2 in a row"), 3, log)
        self.assertIn("It reached update 9, past 6, so the count starts again: crash 1 of CRASH_LIMIT 2 in a row, 3 in all", log)
        starts = self.starts()
        self.assertEqual(len(starts), 4)
        self.assertNotIn("--resume", starts[0])
        self.assertTrue(all("--resume" in s for s in starts[1:]))
        self.assertIn("evaluate --a runs/ppo/t/latest.pt --b benchmark", self.read("stubs", "calls.txt"), "the final evaluation as before")

    def test_crashes_with_no_new_update_stop_the_job(self):
        # The second and third starts replay updates 3 and 4 from a checkpoint at 2, then crash: nothing new.
        code, log = self.job(["updates=4 exit=1", "from=2 updates=2 exit=1", "from=2 updates=1 exit=1", "updates=1 end=done"])
        self.assertEqual(code, 1, log)
        self.assertIn("It reached update 4, past 0, so the count starts again: crash 1 of CRASH_LIMIT 3 in a row", log)
        self.assertIn("It reached update 4, nothing past 4: crash 2 of CRASH_LIMIT 3 in a row", log)
        self.assertIn("It reached update 4, nothing past 4: crash 3 of CRASH_LIMIT 3 in a row", log)
        self.assertIn("STOPPED: training crashed 3 times in a row without a new update", log)
        self.assertEqual(len(self.starts()), 3)
        self.assertFalse(os.path.exists(self.path("runs", "cloud-job", "ppo.done")))

    def test_the_machine_is_stopped_whether_the_job_finishes_or_fails(self):
        stop = "STOP_COMMAND='echo stopped >> \"$STUBS/calls.txt\"'"
        code, log = self.job(["updates=4 exit=1", "from=2 updates=2 exit=1", "from=2 updates=1 exit=1"], stop)
        self.assertEqual(code, 1, log)
        self.assertLess(log.index("STOPPED: training crashed"), log.index("stopping the machine"), log)
        self.assertEqual(self.read("stubs", "calls.txt").splitlines().count("stopped"), 1)
        os.remove(self.path("stubs", "calls.txt"))
        for name in os.listdir(self.path("runs", "cloud-job")):
            if name not in ("settings.sh", "setup.done"):
                path = self.path("runs", "cloud-job", name)
                if os.path.isfile(path):
                    os.remove(path)
        shutil.rmtree(self.path("runs", "ppo"), ignore_errors=True)
        code, log = self.job(["updates=2 end=done"], stop)
        self.assertFinished(code, log)
        self.assertLess(log.index("== finished"), log.index("stopping the machine"), log)
        self.assertEqual(self.read("stubs", "calls.txt").splitlines().count("stopped"), 1)

    def test_cuda_that_will_not_start_is_waited_for(self):
        # 2026-11-09: main started as an exploiter's process exited, and CUDA would not initialise. The first
        # probe passes; the trainer still fails; the next two probes fail, the third passes.
        error = "RuntimeError: CUDA driver initialization failed, you might not have a CUDA gpu."
        code, log = self.job([f"out='{error}' exit=1", "updates=2 end=done"], "GPU_TRIES=4", gpu=["ok", "fail", "fail", "ok"])
        self.assertFinished(code, log)
        self.assertIn("training exited with an error: CUDA would not start.", log)
        self.assertIn("starting it again in 1s", log, "CUDA_RETRY_SECONDS, not RETRY_SECONDS")
        self.assertEqual(log.count("the GPU is not ready (RuntimeError: CUDA driver initialization failed"), 2, log)
        self.assertIn("the GPU is ready (try 3)", log)
        self.assertEqual(self.read("stubs", "probes").strip(), "4")
        self.assertEqual(len(self.starts()), 2)

    def test_a_gpu_that_never_comes_back_still_meets_the_crash_rule(self):
        code, log = self.job(["exit=1"] * 3, "GPU_TRIES=2", gpu=["fail"] * 10)
        self.assertEqual(code, 1, log)
        self.assertEqual(log.count("starting the trainer anyway"), 3)
        self.assertIn("STOPPED: training crashed 3 times in a row", log)

    def test_a_stalled_trainer_is_killed_and_resumed(self):
        code, log = self.job(["updates=2 stall=1", "updates=1 end=done"], "STALL_MINUTES=0.05")
        self.assertFinished(code, log)
        self.assertIn("stall: the trainer has written nothing to its log for", log)
        self.assertIn("memory: the container holds 1024 MB, at most 2048 MB so far, of 175104 MB", log)
        self.assertIn("fake stacks", log, "SIGUSR1 before the kill")
        self.assertIn("training exited with an error: it wrote nothing to its log for 0.05 minutes and was killed. It reached update 2, past 0, so the count starts again: crash 1", log)
        self.assertIn("--resume", self.starts()[1])
        self.assertTrue(os.path.exists(self.path("runs", "cloud-job", "memory.tsv")))

    def test_an_oom_kill_is_named_and_memory_logged(self):
        code, log = self.job(["updates=2 oom=1", "updates=1 end=done"])
        self.assertFinished(code, log)
        self.assertIn("training exited with an error: the kernel's OOM killer ended it (memory.events oom_kill 0, now 1)", log)
        self.assertIn("memory.events: low 0 high 0 max 0 oom 0 oom_kill 1", log)
        self.assertIn("memory.stat: anon 1000 MB  file 50 MB  kernel 1 MB  shmem 0 MB", log)

    def test_the_restart_file_resumes_rather_than_finishing(self):
        code, log = self.job(["updates=2 restart=1 end='signal 15'", "updates=1 end=done"])
        self.assertFinished(code, log)
        self.assertIn("restarting runs/ppo/t with its settings as they are now", log)
        self.assertFalse(os.path.exists(self.path("runs", "cloud-job", "restart")))
        starts = self.starts()
        self.assertEqual(len(starts), 2)
        self.assertIn("--resume", starts[1])
        self.assertNotIn("training exited with an error", log)

    def test_exploiter_sets_go_to_the_exploiters_alone(self):
        sets = "ppo.lr=3.0e-4 ppo.entropy=0.03"
        plan = ["updates=2 end='until update 2'", "updates=2 end='updates done'", "updates=1 end='updates done'"]
        code, log = self.job(plan, f'EXPLOITER_EVERY=2 EXPLOITER_UPDATES=2 EXPLOITER_SETS="{sets}"')
        self.assertFinished(code, log)
        main, exploiter, again = self.starts()
        self.assertIn("--run t --set league.exploiter_dir=runs/ppo/t-exploiters --set league.exploiter_share=0.15 --until 2", main)
        self.assertIn("--run t-x1 --set init_from=runs/cloud-job/league/main-r1.pt", exploiter)
        self.assertIn("--set eval.every=0 --set ppo.lr=3.0e-4 --set ppo.entropy=0.03 --max-minutes", exploiter)
        for start in (main, again):
            self.assertNotIn("ppo.lr", start)
        self.assertIn("--until 4 --resume", again)
        self.assertIn(f"exploiter t-x1 against main's update 2, with {sets}", log)
        self.assertEqual(self.read("runs", "cloud-job", "league.round").strip(), "1")
        self.assertEqual(json.loads(self.read("runs", "cloud-job", "league.jsonl"))["name"], "x-r1")
        self.assertTrue(os.path.exists(self.path("runs", "ppo", "t-exploiters", "r1.pt")))


if __name__ == "__main__":
    unittest.main()
