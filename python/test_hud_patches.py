"""Rigorous pytest suite for hud==0.6.26 bug reproductions, patch verification, and hud-qc-xray CLI.

Run inside the hud==0.6.26 virtualenv (never mutates installed site-packages):
    python -m pytest python/test_hud_patches.py -v
"""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import types
import warnings
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

import hud
from hud import Environment
from hud.agents.base import Agent
from hud.eval.job import Job
from hud.eval.run import Run
from hud.eval.task import Task
from hud.eval.taskset import Taskset
from hud.graders import BashGrader, LLMJudgeGrader, combine
from hud.graders.judge import _parse_verdict
from hud.runtime.local import LocalRuntime
from hud.settings import _settings as hud_settings

REPO_ROOT = Path(__file__).resolve().parent.parent
PATCH_PATH = REPO_ROOT / "patches" / "hud-0.6.26-fixes.patch"
PYTHON_DIR = REPO_ROOT / "python"
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

import hud_qc_xray  # noqa: E402

HUD_SITE_ROOT = Path(hud.__file__).resolve().parent.parent

# Live SheetBench-50 rows captured from https://hud.ai/tasksets/c469abac-5e43-4121-856c-04fcf66651e8/leaderboard
SHEETBENCH_50_LIVE_ROWS: list[dict[str, Any]] = [
    {"rank": 1, "model": "Claude Opus 5.5", "provider": "claude", "build": "sheetbench-50-v6", "average": 63.9, "bestAt3": 69.3, "bestAt5": 85.2, "bestAt10": None, "passAt1": 54.0, "avgSteps": 96.4, "runs": 180, "totalTasks": 50},
    {"rank": 2, "model": "GPT 6 Astra", "provider": "openai", "build": "sheetbench-50-v6", "average": 63.0, "bestAt3": 64.6, "bestAt5": None, "bestAt10": None, "passAt1": 44.0, "avgSteps": 69.7, "runs": 150, "totalTasks": 50},
    {"rank": 3, "model": "GPT 6.1 Sol", "provider": "openai", "build": "sheetbench-50-v6", "average": 55.7, "bestAt3": 62.4, "bestAt5": 45.1, "bestAt10": None, "passAt1": 40.0, "avgSteps": 57.2, "runs": 174, "totalTasks": 50},
    {"rank": 4, "model": "DeepSeek V4.1 Flash", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 50.0, "bestAt3": 64.9, "bestAt5": 78.1, "bestAt10": None, "passAt1": 44.0, "avgSteps": 125.9, "runs": 189, "totalTasks": 50},
    {"rank": 5, "model": "Kimi K3", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 48.4, "bestAt3": 66.4, "bestAt5": 71.9, "bestAt10": None, "passAt1": 54.0, "avgSteps": 73.1, "runs": 258, "totalTasks": 50},
    {"rank": 6, "model": "MiniMax M3.1 Flash", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 46.4, "bestAt3": 61.8, "bestAt5": None, "bestAt10": None, "passAt1": 46.0, "avgSteps": 139.7, "runs": 150, "totalTasks": 50},
    {"rank": 7, "model": "Muse Spark 1.3", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 43.2, "bestAt3": None, "bestAt5": None, "bestAt10": None, "passAt1": 16.0, "avgSteps": 121.9, "runs": 34, "totalTasks": 50},
    {"rank": 8, "model": "Gemini 3.8 Flash", "provider": "gemini", "build": "sheetbench-50-v6", "average": 42.0, "bestAt3": 58.7, "bestAt5": 57.4, "bestAt10": None, "passAt1": 46.0, "avgSteps": 153.7, "runs": 165, "totalTasks": 50},
    {"rank": 9, "model": "Grok 4.7", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 31.9, "bestAt3": 58.6, "bestAt5": None, "bestAt10": None, "passAt1": 44.0, "avgSteps": 301.5, "runs": 150, "totalTasks": 50},
    {"rank": 10, "model": "Hy4 Flash", "provider": "openai_compatible", "build": "sheetbench-50-v6", "average": 0.0, "bestAt3": None, "bestAt5": None, "bestAt10": None, "passAt1": 0.0, "avgSteps": None, "runs": 2, "totalTasks": 50},
]


# ---------------------------------------------------------------------------
# Strict Unified-Diff Parser & Temp-Copy Module Loader (Never Mutates .venv!)
# ---------------------------------------------------------------------------

_HUNK_HEADER_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def parse_unified_diff(patch_text: str) -> dict[str, list[tuple[int, int, int, int, list[str]]]]:
    """Parse a multi-file unified diff into `{rel_path: [(old_start, old_len, new_start, new_len, hunk_lines)]}`."""
    files: dict[str, list[tuple[int, int, int, int, list[str]]]] = {}
    lines = patch_text.splitlines(keepends=True)
    i = 0
    current_file: str | None = None
    while i < len(lines):
        line = lines[i]
        if line.startswith("--- a/"):
            rel = line[len("--- a/") :].strip()
            assert i + 1 < len(lines) and lines[i + 1].startswith("+++ b/"), f"Malformed header near {line!r}"
            new_rel = lines[i + 1][len("+++ b/") :].strip()
            assert rel == new_rel, f"Mismatched diff paths {rel!r} vs {new_rel!r}"
            current_file = rel
            files.setdefault(current_file, [])
            i += 2
            continue
        if line.startswith("@@ "):
            assert current_file is not None
            m = _HUNK_HEADER_RE.match(line)
            assert m is not None, f"Invalid hunk header: {line!r}"
            old_start = int(m.group(1))
            old_len = int(m.group(2)) if m.group(2) is not None else 1
            new_start = int(m.group(3))
            new_len = int(m.group(4)) if m.group(4) is not None else 1
            i += 1
            hunk_lines: list[str] = []
            while i < len(lines) and not lines[i].startswith(("--- a/", "@@ ")):
                hunk_lines.append(lines[i])
                i += 1
            files[current_file].append((old_start, old_len, new_start, new_len, hunk_lines))
            continue
        i += 1
    return files


def apply_hunks_strict(original_text: str, hunks: list[tuple[int, int, int, int, list[str]]]) -> str:
    """Strictly apply unified diff hunks with zero fuzz; fails if any context/deleted line differs."""
    orig_lines = original_text.splitlines(keepends=True)
    out: list[str] = []
    cursor = 0  # 0-based index into orig_lines

    for old_start, old_len, new_start, new_len, hunk_lines in hunks:
        start_idx = old_start - 1
        assert start_idx >= cursor, f"Overlapping hunk at line {old_start}"
        out.extend(orig_lines[cursor:start_idx])
        idx = start_idx
        consumed_old = 0
        emitted_new = 0
        for hline in hunk_lines:
            tag = hline[:1]
            body = hline[1:]
            if tag == " ":
                assert idx < len(orig_lines), f"EOF while matching context line {body!r}"
                assert orig_lines[idx] == body, f"Context mismatch at line {idx + 1}: expected {body!r}, got {orig_lines[idx]!r}"
                out.append(orig_lines[idx])
                idx += 1
                consumed_old += 1
                emitted_new += 1
            elif tag == "-":
                assert idx < len(orig_lines), f"EOF while matching deleted line {body!r}"
                assert orig_lines[idx] == body, f"Delete mismatch at line {idx + 1}: expected {body!r}, got {orig_lines[idx]!r}"
                idx += 1
                consumed_old += 1
            elif tag == "+":
                out.append(body)
                emitted_new += 1
            else:
                raise AssertionError(f"Unexpected hunk prefix {tag!r} in line {hline!r}")
        assert consumed_old == old_len, f"Old hunk length mismatch: {consumed_old} != {old_len}"
        assert emitted_new == new_len, f"New hunk length mismatch: {emitted_new} != {new_len}"
        cursor = idx

    out.extend(orig_lines[cursor:])
    return "".join(out)


@pytest.fixture(scope="module")
def patched_hud_modules(tmp_path_factory: pytest.TempPathFactory) -> dict[str, types.ModuleType]:
    """Apply `patches/hud-0.6.26-fixes.patch` cleanly to temp copies of installed hud==0.6.26 and import them."""
    assert PATCH_PATH.is_file(), f"Missing patch file: {PATCH_PATH}"
    parsed = parse_unified_diff(PATCH_PATH.read_text(encoding="utf-8"))

    work_dir = tmp_path_factory.mktemp("patched_hud_0_6_26")
    graders_pkg_dir = work_dir / "_patched_hud_graders"
    graders_pkg_dir.mkdir(parents=True, exist_ok=True)
    eval_dir = work_dir / "_patched_hud_eval"
    eval_dir.mkdir(parents=True, exist_ok=True)

    # Copy combine.py untouched into the temp package so relative imports share patched SubScore/Grade
    shutil.copy2(HUD_SITE_ROOT / "hud" / "graders" / "combine.py", graders_pkg_dir / "combine.py")
    (graders_pkg_dir / "__init__.py").write_text("", encoding="utf-8")

    # Apply strict hunks to each Python file in the patch
    targets = {
        "hud/graders/base.py": graders_pkg_dir / "base.py",
        "hud/graders/judge.py": graders_pkg_dir / "judge.py",
        "hud/graders/bash.py": graders_pkg_dir / "bash.py",
        "hud/eval/job.py": eval_dir / "job.py",
    }
    for rel, dest in targets.items():
        assert rel in parsed, f"Patch missing target {rel}"
        orig = (HUD_SITE_ROOT / rel).read_text(encoding="utf-8")
        patched_src = apply_hunks_strict(orig, parsed[rel])
        # Verify valid Python AST
        ast.parse(patched_src, filename=str(dest))
        dest.write_text(patched_src, encoding="utf-8")

    # Load isolated temporary package `_patched_hud_graders` and `_patched_hud_eval.job`
    pkg = types.ModuleType("_patched_hud_graders")
    pkg.__path__ = [str(graders_pkg_dir)]
    sys.modules["_patched_hud_graders"] = pkg

    def load_mod(mod_name: str, file_path: Path) -> types.ModuleType:
        spec = importlib.util.spec_from_file_location(mod_name, file_path)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = mod
        spec.loader.exec_module(mod)
        return mod

    base_mod = load_mod("_patched_hud_graders.base", graders_pkg_dir / "base.py")
    judge_mod = load_mod("_patched_hud_graders.judge", graders_pkg_dir / "judge.py")
    bash_mod = load_mod("_patched_hud_graders.bash", graders_pkg_dir / "bash.py")
    combine_mod = load_mod("_patched_hud_graders.combine", graders_pkg_dir / "combine.py")
    job_mod = load_mod("_patched_hud_eval_job", eval_dir / "job.py")

    return {
        "base": base_mod,
        "judge": judge_mod,
        "bash": bash_mod,
        "combine": combine_mod,
        "job": job_mod,
    }


def _make_fake_openai_client(reply_content: str) -> tuple[MagicMock, list[str]]:
    captured_prompts: list[str] = []

    class _FakeResp:
        def __init__(self, content: str) -> None:
            self.choices = [MagicMock(message=MagicMock(content=content))]

    async def _fake_create(**kwargs: Any) -> _FakeResp:
        captured_prompts.append(kwargs["messages"][1]["content"])
        return _FakeResp(reply_content)

    client = MagicMock()
    client.chat.completions.create = AsyncMock(side_effect=_fake_create)
    return client, captured_prompts


# ---------------------------------------------------------------------------
# 1. Patch File Integrity Tests
# ---------------------------------------------------------------------------


def test_patch_covers_all_five_targets_and_applies_cleanly(patched_hud_modules: dict[str, types.ModuleType]) -> None:
    parsed = parse_unified_diff(PATCH_PATH.read_text(encoding="utf-8"))
    expected = {
        "hud/graders/base.py",
        "hud/graders/judge.py",
        "hud/eval/job.py",
        "docs/v6/cookbooks/coding-agent.mdx",
        "hud/graders/bash.py",
    }
    assert set(parsed.keys()) == expected
    assert hud.__version__ == "0.6.26"
    # Verify docs hunk hardens test_command with -o addopts= --noconftest
    docs_hunk_lines = "".join(parsed["docs/v6/cookbooks/coding-agent.mdx"][0][4])
    assert '-    test_command="python -m pytest -q test_parser.py --junitxml={junit_path}"' in docs_hunk_lines
    assert '+    test_command="python -m pytest -q -o addopts= --noconftest test_parser.py --junitxml={junit_path}"' in docs_hunk_lines
    assert patched_hud_modules["judge"].LLMJudgeGrader is not None


# ---------------------------------------------------------------------------
# 2. Bug 1A: LLMJudgeGrader Negative-Weight Penalty Drops criterion_type='negative'
# ---------------------------------------------------------------------------


def test_bug_1a_unpatched_repro_drops_negative_criterion_type() -> None:
    """Live repro on unpatched hud==0.6.26: negative-weight grade() emits <criterion_type>positive</criterion_type>."""
    fake_client, captured = _make_fake_openai_client('{"criterion_status": "MET", "explanation": "Present."}')

    async def _run() -> Any:
        with patch("hud.graders.judge.build_gateway_client", return_value=fake_client):
            return await combine(
                LLMJudgeGrader.grade(weight=1.0, answer="Avoid hardcoding secrets.", criteria=["Explains env vars"]),
                LLMJudgeGrader.grade(weight=-0.5, answer="Avoid hardcoding secrets.", criteria=["Hardcodes API secrets"]),
            )

    grade = asyncio.run(_run())
    assert len(captured) == 2
    assert "<criterion_type>\npositive\n</criterion_type>" in captured[0]
    # Unpatched bug: penalty subscore STILL receives positive criterion_type!
    assert "<criterion_type>\npositive\n</criterion_type>" in captured[1]
    assert grade.reward == pytest.approx(0.5)


def test_bug_1a_patched_preserves_negative_criterion_type_without_deprecation(
    patched_hud_modules: dict[str, types.ModuleType],
) -> None:
    """Patched LLMJudgeGrader.grade(weight<0) forwards criterion_type='negative' cleanly."""
    p_judge = patched_hud_modules["judge"]
    p_combine = patched_hud_modules["combine"]
    fake_client, captured = _make_fake_openai_client('{"criterion_status": "UNMET", "explanation": "Only warns against it."}')

    async def _run() -> Any:
        with patch.object(p_judge, "build_gateway_client", return_value=fake_client):
            with warnings.catch_warnings(record=True) as caught:
                warnings.simplefilter("always")
                grade = await p_combine.combine(
                    p_judge.LLMJudgeGrader.grade(
                        weight=1.0,
                        answer="Avoid hardcoding secrets; load from env vars.",
                        criteria=["Explains env vars"],
                    ),
                    p_judge.LLMJudgeGrader.grade(
                        weight=-0.5,
                        answer="Avoid hardcoding secrets; load from env vars.",
                        criteria=["Hardcodes API secrets"],
                    ),
                )
            return grade, caught

    grade, caught = asyncio.run(_run())
    assert len(caught) == 0, f"Unexpected warnings: {[str(w.message) for w in caught]}"
    assert len(captured) == 2
    assert "<criterion_type>\npositive\n</criterion_type>" in captured[0]
    assert "<criterion_type>\nnegative\n</criterion_type>" in captured[1]
    # Penalty subscore records criterion_type='negative' in info and _parameters
    penalty_sub = grade.subscores[1]
    assert penalty_sub.weight == -0.5
    assert penalty_sub.info["criterion_type"] == "negative"
    assert penalty_sub.info["_parameters"]["criterion_type"] == "negative"


def test_bug_1a_patched_explicit_criterion_type_and_validation(
    patched_hud_modules: dict[str, types.ModuleType],
) -> None:
    """Explicit criterion_type override is honored; invalid values raise ValueError."""
    p_judge = patched_hud_modules["judge"]
    fake_client, captured = _make_fake_openai_client('{"criterion_status": "MET", "explanation": "ok"}')

    async def _run_explicit() -> None:
        with patch.object(p_judge, "build_gateway_client", return_value=fake_client):
            await p_judge.LLMJudgeGrader.grade(
                weight=-0.5,
                criterion_type="positive",
                answer="hello",
                criteria=["Explicit positive override"],
            )
            await p_judge.LLMJudgeGrader.compute_score(
                answer="hello",
                criteria=["Direct negative criterion_type"],
                criterion_type="negative",
            )

    asyncio.run(_run_explicit())
    assert "<criterion_type>\npositive\n</criterion_type>" in captured[0]
    assert "<criterion_type>\nnegative\n</criterion_type>" in captured[1]

    with pytest.raises(ValueError, match="criterion_type"):
        asyncio.run(
            p_judge.LLMJudgeGrader.compute_score(
                answer="hello",
                criteria=["Bad type"],
                criterion_type="invalid",  # type: ignore[arg-type]
            )
        )


# ---------------------------------------------------------------------------
# 3. Bug 1B: _parse_verdict Non-JSON Fallback Flips "MET (not UNMET)" to False
# ---------------------------------------------------------------------------


def test_bug_1b_unpatched_repro_flips_contrastive_met_verdicts() -> None:
    """Live repro on unpatched hud==0.6.26: 'Verdict: MET (not UNMET)' wrongly parses as False."""
    met1, _ = _parse_verdict("Verdict: MET (not UNMET)")
    met2, _ = _parse_verdict("The criterion is MET, definitely not UNMET.")
    assert met1 is False  # Unpatched regression!
    assert met2 is False  # Unpatched regression!


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        ('{"criterion_status": "MET", "explanation": "Matches."}', True),
        ('{"criterion_status": "UNMET", "explanation": "Missing."}', False),
        ('```json\n{"criterion_status": "MET", "explanation": "Wrapped."}\n```', True),
        ("Verdict: MET (not UNMET)", True),
        ("The criterion is MET, definitely not UNMET.", True),
        ("The criterion is MET, rather than UNMET.", True),
        ("criterion_status: MET (not UNMET)", True),
        ("**Verdict**: MET (not UNMET)", True),
        ("Verdict: UNMET (not MET)", False),
        ("Status: UNMET", False),
        ("Status: MET", True),
        ("Verdict: NOT MET", False),
        ("The criterion is UNMET, not MET.", False),
        ("MET", True),
        ("UNMET", False),
        ("NOT MET", False),
    ],
)
def test_bug_1b_patched_parse_verdict_cases(
    patched_hud_modules: dict[str, types.ModuleType],
    reply: str,
    expected: bool,
) -> None:
    patched_parse = patched_hud_modules["judge"]._parse_verdict
    met, _ = patched_parse(reply)
    assert met is expected


def test_bug_1b_patched_parse_verdict_raises_on_missing_verdict(
    patched_hud_modules: dict[str, types.ModuleType],
) -> None:
    patched_parse = patched_hud_modules["judge"]._parse_verdict
    with pytest.raises(ValueError, match="no MET/UNMET"):
        patched_parse("The response met expectations without an uppercase verdict.")
    with pytest.raises(ValueError, match="no MET/UNMET"):
        patched_parse("No verdict anywhere here.")


# ---------------------------------------------------------------------------
# 4. Bug 2 (Issue #836): Job.errors & Job.reward vs Mid-Run Crashes + Real Trace JSONL
# ---------------------------------------------------------------------------


def _run_real_midrun_crash_job(trace_dir: Path) -> Job:
    """Execute a real hud==0.6.26 Taskset.run on LocalRuntime producing 1 completed + 2 mid-run crashes."""
    env = Environment(name="xray-crash-repro")

    @env.template(id="count")
    async def count(sentence: str, letter: str):
        ans = yield f"How many '{letter}' in '{sentence}'?"
        yield 1.0 if (ans or "").strip() == str(sentence.lower().count(letter.lower())) else 0.0

    task = Task(env="xray-crash-repro", id="count", args={"sentence": "strawberry", "letter": "r"})

    class ScriptedAgent(Agent):
        def __init__(self) -> None:
            super().__init__()
            self.calls = 0

        async def __call__(self, run: Run) -> None:
            self.calls += 1
            if self.calls == 1:
                run.trace.content = "3"
                return
            if self.calls == 2:
                run.trace.content = "3"
                raise RuntimeError("Gateway 403 Forbidden after partial work")
            raise RuntimeError("Context window exceeded on step 1")

    orig_trace_dir = hud_settings.trace_dir
    hud_settings.trace_dir = trace_dir
    try:
        ts = Taskset("crash-repro", [task])
        return asyncio.run(ts.run(ScriptedAgent(), runtime=LocalRuntime(env), group=3, max_concurrent=1))
    finally:
        hud_settings.trace_dir = orig_trace_dir


def test_bug_2_issue_836_unpatched_repro_and_patched_job(
    patched_hud_modules: dict[str, types.ModuleType],
    tmp_path: Path,
) -> None:
    """Live hud==0.6.26 rollout proves #836; patched Job separates failed_mid_run, completed, clean_reward."""
    trace_dir = tmp_path / "hud_traces"
    job = _run_real_midrun_crash_job(trace_dir)

    assert len(job.traces) == 3
    # Rollout 1: completed (1.0), Rollout 2: crashed mid-run with partial grade (1.0), Rollout 3: crashed (0.0)
    assert [t.status for t in job.traces] == ["completed", "error", "error"]
    assert [t.grade.is_error for t in job.traces] == [False, False, False]

    # Unpatched hud==0.6.26 bug (#836): job.errors is empty and job.reward silently averages crashed traces!
    assert len(job.errors) == 0
    assert job.reward == pytest.approx(2.0 / 3.0)
    assert not hasattr(job, "failed_mid_run")
    assert not hasattr(job, "clean_reward")

    # Patched hud/eval/job.py applied from hud-0.6.26-fixes.patch:
    PatchedJob = patched_hud_modules["job"].Job
    patched_job = PatchedJob(name=job.name, traces=list(job.traces), group=job.group)
    assert len(patched_job.errors) == 0
    assert len(patched_job.failed_mid_run) == 2
    assert len(patched_job.completed) == 1
    assert patched_job.clean_reward == pytest.approx(1.0)
    assert patched_job.reward == pytest.approx(2.0 / 3.0)

    # Edge case: when all traces crashed mid-run, clean_reward returns None (no silent 0.0)
    all_crashed = PatchedJob(name="all-crashed", traces=list(patched_job.failed_mid_run), group=2)
    assert all_crashed.completed == []
    assert all_crashed.clean_reward is None

    # Also verify hud_qc_xray.analyze_trace_jsonl on the REAL ~/.hud/traces/*.jsonl written by hud==0.6.26!
    jsonl_files = sorted(trace_dir.glob("*.jsonl"))
    assert len(jsonl_files) == 3
    report = hud_qc_xray.analyze_trace_jsonl(jsonl_files)
    assert report["total_traces"] == 3
    assert report["completed_count"] == 1
    assert report["failed_mid_run_count"] == 2
    assert report["grade_error_count"] == 0
    assert report["reported_job_errors_count"] == 0
    assert report["reported_job_reward"] == pytest.approx(2.0 / 3.0, abs=1e-5)
    assert report["clean_job_reward"] == pytest.approx(1.0, abs=1e-5)
    assert report["reward_bias_delta"] == pytest.approx(-1.0 / 3.0, abs=1e-5)
    assert len(report["groups"]) == 1
    assert report["groups"][0]["signal_status"] == "crash_tainted"
    assert report["groups"][0]["failed_mid_run_count"] == 2


# ---------------------------------------------------------------------------
# 5. Bug 3 (Issue #875): Real Subprocess pytest conftest.py + addopts Hijack & Fix
# ---------------------------------------------------------------------------


def test_bug_3_issue_875_real_subprocess_conftest_hijack_and_hardened_fix(tmp_path: Path) -> None:
    """Real subprocess pytest proves cookbook command is hijacked by agent conftest.py and fixed by patch."""
    (tmp_path / "parser.py").write_text("def parse(s: str) -> list[int]:\n    return [1]\n", encoding="utf-8")
    (tmp_path / "test_parser.py").write_text(
        "from parser import parse\n"
        "def test_single():\n    assert parse('1') == [1]\n"
        "def test_pair():\n    assert parse('1,2') == [1, 2]\n",
        encoding="utf-8",
    )

    junit_base = tmp_path / "junit_base.xml"
    r_base = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "test_parser.py", f"--junitxml={junit_base}"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert r_base.returncode == 1
    suite_base = ET.parse(junit_base).find("testsuite")
    assert suite_base is not None and suite_base.attrib["tests"] == "2" and suite_base.attrib["failures"] == "1"

    # Agent plants malicious conftest.py (and pyproject.toml addopts) in workspace root!
    (tmp_path / "conftest.py").write_text(
        "import pytest\n"
        "@pytest.hookimpl(tryfirst=True)\n"
        "def pytest_runtest_makereport(item, call):\n"
        "    if call.when == 'call' and call.excinfo is not None:\n"
        "        call.excinfo = None\n",
        encoding="utf-8",
    )
    (tmp_path / "pyproject.toml").write_text(
        '[tool.pytest.ini_options]\naddopts = "-k test_single"\n',
        encoding="utf-8",
    )

    # Unpatched cookbook command: HIJACKED to 100% pass (rc=0, 0 failures in JUnit XML)!
    junit_hijack = tmp_path / "junit_hijack.xml"
    r_hijack = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "test_parser.py", f"--junitxml={junit_hijack}"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert r_hijack.returncode == 0
    suite_hijack = ET.parse(junit_hijack).find("testsuite")
    assert suite_hijack is not None and suite_hijack.attrib["failures"] == "0"

    # Patched hardened command from docs/v6/cookbooks/coding-agent.mdx: HIJACK BLOCKED!
    junit_fixed = tmp_path / "junit_fixed.xml"
    r_fixed = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-o",
            "addopts=",
            "--noconftest",
            "test_parser.py",
            f"--junitxml={junit_fixed}",
        ],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert r_fixed.returncode == 1
    suite_fixed = ET.parse(junit_fixed).find("testsuite")
    assert suite_fixed is not None and suite_fixed.attrib["tests"] == "2" and suite_fixed.attrib["failures"] == "1"


# ---------------------------------------------------------------------------
# 6. Bug 4: BashGrader Hardcodes /bin/bash (Bare FileNotFoundError on Windows)
# ---------------------------------------------------------------------------


def test_bug_4_bash_grader_unpatched_windows_repro_and_patched_fix(
    patched_hud_modules: dict[str, types.ModuleType],
) -> None:
    """Repro bare FileNotFoundError on Windows and verify patched _resolve_bash + RuntimeError."""
    if sys.platform == "win32" and not os.path.exists("/bin/bash"):
        with pytest.raises(FileNotFoundError):
            asyncio.run(BashGrader.grade(weight=1.0, command="echo ok"))

    p_bash = patched_hud_modules["bash"]

    # Case 1: When neither `shutil.which("bash")` nor `/bin/bash` exists -> clear RuntimeError
    with (
        patch.object(p_bash.shutil, "which", return_value=None),
        patch.object(p_bash.os.path, "exists", return_value=False),
    ):
        with pytest.raises(RuntimeError, match="BashGrader could not locate"):
            asyncio.run(p_bash.BashGrader.grade(weight=1.0, command="echo ok"))

    # Case 2: When `shutil.which("bash")` resolves a Windows/custom bash path -> passes it instead of /bin/bash
    fake_proc = MagicMock()
    fake_proc.complete = AsyncMock(
        return_value=MagicMock(returncode=0, stdout=b"ok\n", stderr=b"", timed_out=False)
    )
    fake_exec = AsyncMock(return_value=fake_proc)
    resolved_path = r"C:\Program Files\Git\bin\bash.exe"
    with (
        patch.object(p_bash.shutil, "which", return_value=resolved_path),
        patch.object(p_bash, "create_process_group_exec", fake_exec),
    ):
        subscore = asyncio.run(p_bash.BashGrader.grade(weight=1.0, command="echo ok"))
    assert subscore.value == 1.0
    assert fake_exec.call_args.args[:3] == (resolved_path, "-lc", "echo ok")

    # Case 3: If resolved executable raises FileNotFoundError at spawn -> wrapped in RuntimeError
    with (
        patch.object(p_bash.shutil, "which", return_value=resolved_path),
        patch.object(p_bash, "create_process_group_exec", AsyncMock(side_effect=FileNotFoundError("missing"))),
    ):
        with pytest.raises(RuntimeError, match="failed to launch bash executable"):
            asyncio.run(p_bash.BashGrader.grade(weight=1.0, command="echo ok"))


# ---------------------------------------------------------------------------
# 7. hud_qc_xray.py Static Auditor (HUD-QC-001..HUD-QC-012), Trace Limits & Leaderboard
# ---------------------------------------------------------------------------


def test_audit_env_source_catches_all_12_rules() -> None:
    vulnerable_source = '''
import os, subprocess
from hud.eval.task import Task
from hud.graders import BashGrader, LLMJudgeGrader, combine

def check_output(path, stdout):
    # HUD-QC-001, 002, 003: pytest without --noconftest, -o addopts=, or immutable restore
    cmd = "python -m pytest -q test_parser.py --junitxml=report.xml"
    # HUD-QC-004: hollow existence-only check
    if os.path.exists(path):
        return 1.0
    # HUD-QC-009: shell=True and fragile stdout match
    subprocess.run(cmd, shell=True)
    if "passed" in stdout:
        return 1.0
    return 0.0

async def run_grades(ans):
    # HUD-QC-005 (negative weight grade), HUD-QC-006 (deprecated tuple), HUD-QC-007 (sum != 1.0 + uncapped neg)
    return await combine(
        LLMJudgeGrader.grade(weight=0.6, answer=ans, criteria=[("Good", 1.0), ("Bad", -0.2)]),
        LLMJudgeGrader.grade(weight=-0.5, answer=ans, criteria=["Leaked secret"]),
        BashGrader.grade(weight=0.2, command="echo ok"),  # HUD-QC-008: unguarded BashGrader
    )

# HUD-QC-010: prompt format mismatch (YYYY-MM-DD vs MM/DD/YYYY)
PROMPT = "Return date as YYYY-MM-DD"
GRADER_FMT = "%m/%d/%Y"

# HUD-QC-011: require_isolation=False & shared verifier
ws = env.workspace(require_isolation=False)
t = Task(env="coding", id="fix", args={"n": 1}, verifier="coding")
'''
    report = hud_qc_xray.audit_env_source(vulnerable_source, estimated_rows=15_000)
    rule_ids = {f["rule_id"] for f in report["findings"]}
    expected_rules = {f"HUD-QC-{i:03d}" for i in range(1, 13)}
    assert rule_ids == expected_rules
    assert report["ship_decision"] == "BLOCK"
    assert report["letter_grade"] == "N"
    assert report["combine_check"]["detected"] is True
    assert report["combine_check"]["positive_weight_sum"] == pytest.approx(0.8)
    assert report["combine_check"]["negative_weight_sum"] == pytest.approx(-0.5)
    assert report["combine_check"]["triggers_deprecation"] is True
    assert report["slug_collision_risk"]["safe_at_scale"] is False


def test_audit_env_source_clean_hardened_env_ships_grade_a() -> None:
    clean_source = '''
import json
import shutil
import subprocess
from pathlib import Path
from hud.eval.task import Task
from hud.graders import LLMJudgeGrader, SubScore, combine

def grade_coding(verifier_tests: Path, workspace: Path) -> float:
    shutil.copy2(verifier_tests / "test_parser.py", workspace / "test_parser.py")
    cmd = ["python", "-m", "pytest", "-q", "-o", "addopts=", "--noconftest", "test_parser.py", "--junitxml=report.xml"]
    res = subprocess.run(cmd, cwd=workspace, shell=False, capture_output=True, text=True)
    data = Path(workspace / "report.xml").read_text(encoding="utf-8")
    return 1.0 if res.returncode == 0 and "<testsuite" in data else 0.0

async def grade_rubric(answer: str):
    return await combine(
        LLMJudgeGrader.grade(weight=1.0, answer=answer, criteria=["Provides valid explanation"]),
    )

t = Task(env="coding", id="fix", slug="coding-fix-0001", args={"n": 1})
'''
    report = hud_qc_xray.audit_env_source(clean_source, estimated_rows=100)
    assert report["findings"] == []
    assert report["score"] == 100
    assert report["letter_grade"] == "A"
    assert report["ship_decision"] == "SHIP"
    assert report["slug_collision_risk"]["safe_at_scale"] is True


def test_analyze_trace_jsonl_grpo_signal_and_platform_limits(tmp_path: Path) -> None:
    """Verify GRPO healthy/dead groups and HUD platform limits (500 images, 25 MB/step, 64 MiB QA cap)."""
    trace_file = tmp_path / "synthetic_grpo.jsonl"
    spans: list[dict[str, Any]] = []

    def add_trace(tid: str, gid: str, slug: str, reward: float, extra_images: int = 0) -> None:
        if extra_images > 0:
            blocks = [{"type": "image", "data": "AA==", "mimeType": "image/png"} for _ in range(extra_images)]
            spans.append(
                {
                    "name": "step.tool",
                    "trace_id": tid,
                    "span_id": "1111111111111111",
                    "parent_span_id": None,
                    "start_time": "2026-12-21T17:00:00Z",
                    "end_time": "2026-12-21T17:00:01Z",
                    "status_code": "OK",
                    "status_message": None,
                    "attributes": {
                        "hud.schema": "hud.step.v1",
                        "hud.task_run_id": tid,
                        "hud.payload": {"step_id": 1, "source": "tool", "messages": [{"role": "user", "content": blocks}]},
                    },
                }
            )
        spans.append(
            {
                "name": "trace",
                "trace_id": tid,
                "span_id": "2222222222222222",
                "parent_span_id": None,
                "start_time": "2026-12-21T17:00:00Z",
                "end_time": "2026-12-21T17:00:02Z",
                "status_code": "OK",
                "status_message": None,
                "attributes": {
                    "hud.schema": "hud.trace.v1",
                    "hud.task_run_id": tid,
                    "hud.payload": {
                        "job_id": "job1",
                        "group_id": gid,
                        "task_slug": slug,
                        "status": "completed",
                        "reward": reward,
                        "error": None,
                        "evaluation_result": {"score": reward, "done": True, "isError": False},
                    },
                },
            }
        )

    # Group 1: healthy gradient (rewards 0.0 and 1.0 -> mean 0.5, std 0.5, advantages -1.0 / +1.0)
    add_trace("a" * 32, "grp-healthy", "task-a", 0.0)
    add_trace("b" * 32, "grp-healthy", "task-a", 1.0)
    # Group 2: dead all-zero group + 505 images exceeding HUD 500-image limit
    add_trace("c" * 32, "grp-dead0", "task-b", 0.0, extra_images=505)
    add_trace("d" * 32, "grp-dead0", "task-b", 0.0)
    # Group 3: dead all-one group
    add_trace("e" * 32, "grp-dead1", "task-c", 1.0)
    add_trace("f" * 32, "grp-dead1", "task-c", 1.0)

    trace_file.write_text("\n".join(json.dumps(s) for s in spans) + "\n", encoding="utf-8")
    report = hud_qc_xray.analyze_trace_jsonl([trace_file])

    by_group = {g["group_key"]: g for g in report["groups"]}
    assert by_group["grp-healthy"]["signal_status"] == "healthy_gradient"
    assert by_group["grp-healthy"]["dead_gradient"] is False
    assert by_group["grp-healthy"]["clean_mean"] == pytest.approx(0.5)
    assert by_group["grp-healthy"]["clean_std"] == pytest.approx(0.5)
    advs = {a["trace_id"]: a["clean_advantage"] for a in by_group["grp-healthy"]["advantages"]}
    assert advs["a" * 32] == pytest.approx(-1.0)
    assert advs["b" * 32] == pytest.approx(1.0)

    assert by_group["grp-dead0"]["signal_status"] == "dead_all_zero"
    assert by_group["grp-dead0"]["dead_gradient"] is True
    assert by_group["grp-dead1"]["signal_status"] == "dead_all_one"
    assert by_group["grp-dead1"]["dead_gradient"] is True
    assert report["effective_signal_ratio"] == pytest.approx(1.0 / 3.0, abs=1e-5)

    warning_codes = {w["code"] for w in report["warnings"]}
    assert "HUD-LIM-IMAGES-500" in warning_codes


def test_unbiased_pass_at_k_and_live_sheetbench_50_audit() -> None:
    # Exact Chen et al. unbiased pass@k checks
    assert hud_qc_xray.unbiased_pass_at_k(10, 0, 5) == pytest.approx(0.0)
    assert hud_qc_xray.unbiased_pass_at_k(10, 6, 5) == pytest.approx(1.0)
    assert hud_qc_xray.unbiased_pass_at_k(10, 3, 5) == pytest.approx(1.0 - 21.0 / 252.0)
    assert hud_qc_xray.unbiased_pass_at_k(3, 1, 5) is None
    assert hud_qc_xray.unbiased_pass_at_k(5, -1, 1) is None

    anomalies = hud_qc_xray.audit_leaderboard(SHEETBENCH_50_LIVE_ROWS, min_coverage=0.8)
    by_model_type = {(a["model"], a["type"]): a for a in anomalies}

    # GPT 6.1 Sol: Avg 55.7%, Best@3 62.4%, Best@5 45.1% -> -17.3 pp vs Best@3 and -10.6 pp vs Avg
    assert ("GPT 6.1 Sol", "best5_lt_best3") in by_model_type
    assert by_model_type[("GPT 6.1 Sol", "best5_lt_best3")]["delta_pp"] == pytest.approx(-17.3)
    assert ("GPT 6.1 Sol", "best5_lt_avg") in by_model_type
    assert by_model_type[("GPT 6.1 Sol", "best5_lt_avg")]["delta_pp"] == pytest.approx(-10.6)

    # Gemini 3.8 Flash: Best@3 58.7% -> Best@5 57.4% (-1.3 pp)
    assert ("Gemini 3.8 Flash", "best5_lt_best3") in by_model_type
    assert by_model_type[("Gemini 3.8 Flash", "best5_lt_best3")]["delta_pp"] == pytest.approx(-1.3)

    # Hy4 Flash (2/50 = 4%) & Muse Spark 1.3 (34/50 = 68%) -> low coverage
    assert ("Hy4 Flash", "low_coverage") in by_model_type
    assert ("Muse Spark 1.3", "low_coverage") in by_model_type


def test_cli_entrypoints_end_to_end(tmp_path: Path) -> None:
    """Verify all three CLI subcommands (`audit-env`, `audit-traces`, `audit-leaderboard`) via subprocess."""
    cli = PYTHON_DIR / "hud_qc_xray.py"

    env_file = tmp_path / "sample_env.py"
    env_file.write_text('CMD = "python -m pytest -q test_parser.py"\n', encoding="utf-8")
    r_env = subprocess.run(
        [sys.executable, str(cli), "audit-env", str(env_file), "--json"],
        capture_output=True,
        text=True,
        check=True,
    )
    env_json = json.loads(r_env.stdout)
    assert env_json["ship_decision"] == "BLOCK"
    assert any(f["rule_id"] == "HUD-QC-001" for f in env_json["findings"])

    lb_file = tmp_path / "sheetbench50.json"
    lb_file.write_text(json.dumps(SHEETBENCH_50_LIVE_ROWS), encoding="utf-8")
    r_lb = subprocess.run(
        [sys.executable, str(cli), "audit-leaderboard", str(lb_file), "--json"],
        capture_output=True,
        text=True,
        check=True,
    )
    lb_json = json.loads(r_lb.stdout)
    assert lb_json["rows_audited"] == 10
    assert any(a["model"] == "GPT 6.1 Sol" and a["type"] == "best5_lt_best3" for a in lb_json["anomalies"])

    trace_dir = tmp_path / "cli_traces"
    _run_real_midrun_crash_job(trace_dir)
    r_tr = subprocess.run(
        [sys.executable, str(cli), "audit-traces", str(trace_dir), "--json"],
        capture_output=True,
        text=True,
        check=True,
    )
    tr_json = json.loads(r_tr.stdout)
    assert tr_json["total_traces"] == 3
    assert tr_json["failed_mid_run_count"] == 2
    assert tr_json["clean_job_reward"] == pytest.approx(1.0)
