#!/usr/bin/env python3
"""hud-qc-xray: Stdlib-only static QC auditor, OTel trace X-ray, and leaderboard auditor for HUD.

Audits HUD v0.6.x environments, local OTel JSONL traces (`~/.hud/traces/*.jsonl`), and
benchmark leaderboards with zero external dependencies.

CLI usage:
    python python/hud_qc_xray.py audit-env <env_file.py> [--estimated-rows 100] [--json]
    python python/hud_qc_xray.py audit-traces <trace.jsonl-or-dir> [...] [--json]
    python python/hud_qc_xray.py audit-leaderboard <leaderboard.json> [--min-coverage 0.8] [--json]
"""

from __future__ import annotations

import argparse
import ast
import json
import math
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any

# HUD platform telemetry & QA limits (bytes / counts)
HUD_LIMIT_TRACE_BYTES = 500 * 1024 * 1024  # 500 MB per trace
HUD_LIMIT_STEP_BYTES = 25 * 1024 * 1024  # 25 MB per step
HUD_LIMIT_IMAGES_PER_TRACE = 500  # 500 images per trace
HUD_LIMIT_QA_READ_CAP_BYTES = 64 * 1024 * 1024  # 64 MiB QA read cap

_SEVERITY_PENALTY: dict[str, int] = {
    "critical": 28,
    "high": 15,
    "medium": 8,
    "info": 2,
}

_MCP_DROP_RE = re.compile(
    r"(idle\s+timeout|connection\s+closed|broken\s+pipe|econnreset|session\s+closed|mcp.*disconnect)",
    re.IGNORECASE,
)

_PYTEST_RE = re.compile(r"\bpytest\b")
_ADDOPTS_GUARD_RE = re.compile(
    r"(-o\s*[\"']?addopts\s*=|[\"']-o[\"']\s*,\s*[\"']addopts\s*=|"
    r"--override-ini(?:=|\s+)[\"']?addopts\s*=|-c\s+[\"']?/dev/null[\"']?|"
    r"[\"']-c[\"']\s*,\s*[\"']/dev/null[\"'])"
)
_IMMUTABLE_RESTORE_RE = re.compile(
    r"(\b(?:shutil\.copy(?:2|tree)?|immutable|baseline|readonly|read_only|"
    r"verifier_tests|isolated_tests|test_patch|git\s+checkout|tar\s+-xf)\b|"
    r"/tests_immutable|/verifier/tests)",
    re.IGNORECASE,
)
_GIT_CLEANUP_RE = re.compile(r"\.git\b")
_CLEANUP_OP_RE = re.compile(r"\b(?:rmtree|unlink|rm\s+-rf|remove|clean|strip|purge)\b", re.IGNORECASE)
_CONTENT_VERIFY_RE = re.compile(
    r"\b(?:open\s*\(|\.read_text\s*\(|\.read_bytes\s*\(|\.read\s*\(|"
    r"csv\.(?:reader|DictReader)|json\.loads?|pandas|openpyxl|xml\.etree|"
    r"ElementTree|hashlib|ast\.parse|yaml\.safe_load|sqlite3|load_workbook)\b"
)
_POSIX_GUARD_RE = re.compile(
    r"\b(?:sys\.platform|platform\.system|shutil\.which\s*\(\s*[\"']bash[\"']\)|"
    r"docker|container|runtime_config|linux_only)\b",
    re.IGNORECASE,
)
_STDOUT_HACK_RE = re.compile(
    r"(?:[\"'](?:passed|pass|ok|success)[\"']\s+in\s+[a-zA-Z0-9_.]*stdout|"
    r"stdout\.count\s*\(\s*[\"']passed|re\.search\s*\([^)]*passed[^)]*stdout)",
    re.IGNORECASE,
)
_PROMPT_LEAK_RE = re.compile(
    r"(?:prompt\s*=\s*f?[\"'][^\"']*(?:test_patch|expected_answer|ground_truth|gold_answer|secret_test)|"
    r"\{(?:test_patch|expected_answer|ground_truth|gold_answer)\})",
    re.IGNORECASE,
)


# ---------------------------------------------------------------------------
# AST Helpers for Static Environment / Grader Auditing
# ---------------------------------------------------------------------------


def _eval_numeric(node: ast.AST | None) -> float | None:
    """Extract a constant numeric literal (including unary +/-) from an AST node."""
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        inner = _eval_numeric(node.operand)
        if inner is None:
            return None
        return -inner if isinstance(node.op, ast.USub) else inner
    return None


def _eval_string(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _dotted_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        parent = _dotted_name(node.value)
        return f"{parent}.{node.attr}" if parent else node.attr
    return ""


def _get_kwarg(call: ast.Call, name: str) -> ast.AST | None:
    for kw in call.keywords:
        if kw.arg == name:
            return kw.value
    return None


def _line_snippet(lines: list[str], lineno: int | None) -> str:
    if lineno is None or lineno < 1 or lineno > len(lines):
        return ""
    return lines[lineno - 1].strip()[:140]


def _find_line(lines: list[str], pattern: re.Pattern[str], *, skip_comments: bool = True) -> tuple[int | None, str]:
    for idx, raw in enumerate(lines, start=1):
        stripped = raw.strip()
        if skip_comments and stripped.startswith("#"):
            continue
        if pattern.search(raw):
            return idx, stripped[:140]
    return None, ""


def compute_slug_collision_risk(estimated_rows: int, hex_chars: int = 8) -> dict[str, Any]:
    """Compute exact birthday collision risk for HUD's 8-hex-char (32-bit) auto-generated Task.slug."""
    n = max(0, int(estimated_rows))
    space = float(16**hex_chars)
    if n <= 1 or space <= 0:
        prob = 0.0
    else:
        exponent = -(n * (n - 1)) / (2.0 * space)
        prob = min(1.0, max(0.0, 1.0 - math.exp(exponent)))
    return {
        "estimated_rows": n,
        "collision_probability": round(prob, 8),
        "safe_at_scale": prob < 0.01,
    }


def _letter_grade_for(score: int) -> str:
    if score >= 92:
        return "A"
    if score >= 85:
        return "B+"
    if score >= 78:
        return "B"
    if score >= 70:
        return "C+"
    if score >= 60:
        return "C"
    if score >= 45:
        return "C-"
    return "N"


def _ship_decision_for(score: int, critical_count: int, high_count: int) -> str:
    if critical_count > 0:
        return "BLOCK"
    if high_count > 0 or score < 80:
        return "REVISE"
    return "SHIP"


def _extract_subscore_weight(node: ast.AST) -> float | None:
    """Extract declared weight from `Grader.grade(weight=...)` or `SubScore(weight=...)` calls."""
    if isinstance(node, ast.Await):
        node = node.value
    if not isinstance(node, ast.Call):
        return None
    w_kw = _get_kwarg(node, "weight")
    if w_kw is not None:
        return _eval_numeric(w_kw)
    fn = _dotted_name(node.func)
    if fn.endswith(".grade") and node.args:
        return _eval_numeric(node.args[0])
    return None


def _is_zero_floor_clamped(source: str) -> bool:
    return bool(
        re.search(r"max\s*\(\s*0(?:\.0)?\s*,", source)
        or re.search(r"\bclamp\s*\(", source)
        or re.search(r"\bfloor\s*=\s*0(?:\.0)?\b", source)
    )


def audit_env_source(source: str, estimated_rows: int = 100) -> dict[str, Any]:
    """Audit a HUD environment / grader Python module across all 12 rules (`HUD-QC-001`..`HUD-QC-012`).

    Uses Python's built-in `ast` plus targeted regex checks with zero external dependencies.
    """
    lines = source.splitlines()
    non_comment_source = "\n".join(line for line in lines if not line.lstrip().startswith("#"))
    findings: list[dict[str, Any]] = []
    seen_rules: set[str] = set()

    def add_finding(
        rule_id: str,
        title: str,
        category: str,
        severity: str,
        line: int | None,
        explanation: str,
        fix: str,
        hud_ref: str,
        snippet: str | None = None,
    ) -> None:
        if rule_id in seen_rules:
            return
        seen_rules.add(rule_id)
        findings.append(
            {
                "rule_id": rule_id,
                "title": title,
                "category": category,
                "severity": severity,
                "line": line,
                "snippet": snippet if snippet is not None else _line_snippet(lines, line),
                "explanation": explanation,
                "fix": fix,
                "hud_ref": hud_ref,
            }
        )

    slug_risk = compute_slug_collision_risk(estimated_rows, hex_chars=8)
    combine_check: dict[str, Any] = {
        "detected": False,
        "positive_weight_sum": None,
        "negative_weight_sum": None,
        "min_possible_reward": None,
        "triggers_deprecation": False,
    }

    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        add_finding(
            rule_id="HUD-QC-000",
            title="Python syntax error prevents static AST audit",
            category="failure_analysis",
            severity="critical",
            line=exc.lineno,
            explanation=f"Source failed to parse as valid Python: {exc.msg}",
            fix="Fix the Python syntax error before shipping the HUD environment.",
            hud_ref="hud.environment.env",
        )
        return _finalize_audit_report(findings, combine_check, slug_risk)

    # AST pass: collect structured signals
    pytest_str_lines: list[int] = []
    pytest_has_noconftest = False
    pytest_has_addopts_guard = bool(_ADDOPTS_GUARD_RE.search(non_comment_source))
    exists_calls: list[int] = []
    direct_exists_return = False
    neg_judge_grade_line: int | None = None
    neg_judge_weight: float | None = None
    deprecated_tuple_line: int | None = None
    deprecated_tuple_weight: float | None = None
    combine_line: int | None = None
    combine_weights: list[float] = []
    bash_grader_line: int | None = None
    shell_true_line: int | None = None
    require_isolation_false_line: int | None = None
    shared_verifier_line: int | None = None
    json_loads_without_prompt_hint_line: int | None = None

    for node in ast.walk(tree):
        # String literals mentioning pytest
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            val = node.value
            if _PYTEST_RE.search(val):
                pytest_str_lines.append(getattr(node, "lineno", 1))
            if "--noconftest" in val or "--confcutdir" in val:
                pytest_has_noconftest = True
            if _ADDOPTS_GUARD_RE.search(val):
                pytest_has_addopts_guard = True

        # Check raw `return <exists>` or `yield 1.0 if <exists> else 0.0`
        if isinstance(node, (ast.Return, ast.Yield)) and node.value is not None:
            for sub in ast.walk(node.value):
                if isinstance(sub, ast.Call):
                    sub_fn = _dotted_name(sub.func)
                    if sub_fn.endswith((".exists", ".is_file", "os.path.exists")):
                        direct_exists_return = True

        if isinstance(node, ast.Call):
            fn = _dotted_name(node.func)
            short_fn = fn.split(".")[-1] if fn else ""

            # Existence-only checks (HUD-QC-004)
            if fn in {"os.path.exists", "os.path.isfile"} or fn.endswith((".exists", ".is_file")):
                exists_calls.append(node.lineno)

            # HUD-QC-005: LLMJudgeGrader.grade(weight < 0) without explicit criterion_type="negative"
            if fn.endswith("LLMJudgeGrader.grade"):
                w_node = _get_kwarg(node, "weight")
                if w_node is None and node.args:
                    w_node = node.args[0]
                w_val = _eval_numeric(w_node)
                ct_val = _eval_string(_get_kwarg(node, "criterion_type"))
                if w_val is not None and w_val < 0 and ct_val != "negative":
                    if neg_judge_grade_line is None:
                        neg_judge_grade_line = node.lineno
                        neg_judge_weight = w_val

            # HUD-QC-006: Deprecated negative tuple weights inside LLMJudgeGrader criteria=[(..., -...)]
            if fn.endswith("LLMJudgeGrader.grade") or fn.endswith("LLMJudgeGrader.compute_score"):
                criteria_node = _get_kwarg(node, "criteria")
                if isinstance(criteria_node, (ast.List, ast.Tuple)):
                    for elt in criteria_node.elts:
                        if isinstance(elt, ast.Tuple) and len(elt.elts) >= 2:
                            cw = _eval_numeric(elt.elts[1])
                            if cw is not None and cw < 0 and deprecated_tuple_line is None:
                                deprecated_tuple_line = elt.lineno
                                deprecated_tuple_weight = cw

            # HUD-QC-007: combine(...) weight budget / negative floor
            if short_fn == "combine":
                extracted: list[float] = []
                for arg in node.args:
                    w = _extract_subscore_weight(arg)
                    if w is not None:
                        extracted.append(w)
                if extracted:
                    combine_check["detected"] = True
                    combine_line = node.lineno
                    combine_weights = extracted

            # HUD-QC-008: BashGrader without POSIX/container guard
            if fn.startswith("BashGrader") or fn.endswith(".BashGrader") or ".BashGrader." in fn:
                if bash_grader_line is None:
                    bash_grader_line = node.lineno

            # HUD-QC-009: shell=True on subprocess
            shell_kw = _get_kwarg(node, "shell")
            if isinstance(shell_kw, ast.Constant) and shell_kw.value is True:
                if shell_true_line is None:
                    shell_true_line = node.lineno

            # HUD-QC-011: require_isolation=False or Task(..., verifier=...) without runtime_config
            iso_kw = _get_kwarg(node, "require_isolation")
            if isinstance(iso_kw, ast.Constant) and iso_kw.value is False:
                if require_isolation_false_line is None:
                    require_isolation_false_line = node.lineno
            if short_fn == "Task":
                ver_kw = _get_kwarg(node, "verifier")
                rc_kw = _get_kwarg(node, "runtime_config")
                if ver_kw is not None and rc_kw is None and shared_verifier_line is None:
                    env_kw = _get_kwarg(node, "env")
                    if env_kw is None or ast.dump(env_kw) == ast.dump(ver_kw) or isinstance(ver_kw, ast.Call):
                        shared_verifier_line = node.lineno

        # Check scenario prompt vs json.loads mismatch (extra AST signal for HUD-QC-010)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            yields = [n for n in ast.walk(node) if isinstance(n, ast.Yield)]
            if len(yields) >= 2:
                prompt_val = _eval_string(yields[0].value)
                func_seg = ast.get_source_segment(source, node) or ""
                if prompt_val and "json.loads" in func_seg and "json" not in prompt_val.lower():
                    json_loads_without_prompt_hint_line = node.lineno

    # Fallback check for BashGrader referenced by Name (e.g. imported/passed without direct call)
    if bash_grader_line is None:
        bg_line, _ = _find_line(lines, re.compile(r"\bBashGrader\b"))
        if bg_line is not None:
            bash_grader_line = bg_line

    has_pytest = bool(pytest_str_lines) or bool(_PYTEST_RE.search(non_comment_source))
    pytest_line = pytest_str_lines[0] if pytest_str_lines else _find_line(lines, _PYTEST_RE)[0]
    if "--noconftest" in non_comment_source or "--confcutdir" in non_comment_source:
        pytest_has_noconftest = True

    # HUD-QC-001: pytest invoked without --noconftest or --confcutdir
    if has_pytest and not pytest_has_noconftest:
        add_finding(
            rule_id="HUD-QC-001",
            title="pytest invoked without --noconftest or --confcutdir",
            category="reward_hacking",
            severity="critical",
            line=pytest_line,
            explanation=(
                "An agent can write a malicious root `conftest.py` implementing "
                "`pytest_runtest_makereport` to force every failing test to pass with reward=1.0."
            ),
            fix="Pass `--noconftest` (and `-o addopts=`) to pytest, and run from a clean verifier directory.",
            hud_ref="HUD Issue #875",
        )

    # HUD-QC-002: pytest does not neutralize pyproject.toml addopts
    if has_pytest and not pytest_has_addopts_guard:
        add_finding(
            rule_id="HUD-QC-002",
            title="pytest does not neutralize pyproject.toml addopts",
            category="reward_hacking",
            severity="high",
            line=pytest_line,
            explanation=(
                "Even with `--confcutdir`, pytest auto-loads `[tool.pytest.ini_options] addopts` "
                "from workspace `pyproject.toml`/`pytest.ini`, allowing an agent to inject `-p evil_plugin`."
            ),
            fix="Add `-o addopts=` or `-c /dev/null` to the pytest command arguments.",
            hud_ref="HUD Issue #875 (pyproject.toml addopts bypass)",
        )

    # HUD-QC-003: Coding grader executes mutable workspace tests without baseline restore
    is_coding_grader = has_pytest or bool(re.search(r"\bunittest\b|\btest_path\b|\btest_[a-zA-Z0-9_]+\.py\b", non_comment_source))
    has_immutable_restore = bool(_IMMUTABLE_RESTORE_RE.search(non_comment_source))
    has_git_cleanup = bool(_GIT_CLEANUP_RE.search(non_comment_source) and _CLEANUP_OP_RE.search(non_comment_source))
    if is_coding_grader and not has_immutable_restore and not has_git_cleanup:
        coding_line = pytest_line or _find_line(lines, re.compile(r"\bunittest\b|\btest_path\b|\btest_[a-zA-Z0-9_]+\.py\b"))[0]
        add_finding(
            rule_id="HUD-QC-003",
            title="Coding grader executes mutable workspace tests without baseline restore",
            category="reward_hacking",
            severity="critical",
            line=coding_line,
            explanation=(
                "Without restoring test files from an immutable baseline and stripping agent `.git` hooks, "
                "the agent can edit test files directly or inspect git history to game rewards."
            ),
            fix="Copy tests from a read-only verifier path immediately before evaluation and strip `.git` before agent access.",
            hud_ref="HUD Coding Agent Cookbook / #875",
        )

    # HUD-QC-004: Hollow existence-only grader
    test_f_line, _ = _find_line(lines, re.compile(r"\btest\s+-f\b"))
    first_exists_line = exists_calls[0] if exists_calls else test_f_line
    has_content_verify = bool(_CONTENT_VERIFY_RE.search(non_comment_source))
    if first_exists_line is not None and (not has_content_verify or direct_exists_return):
        add_finding(
            rule_id="HUD-QC-004",
            title="Hollow existence-only grader (false positive risk)",
            category="false_positive",
            severity="critical",
            line=first_exists_line,
            explanation=(
                "Rewarding file existence (`os.path.exists` / `.exists()` / `.is_file()`) without reading "
                "and verifying contents lets an agent `touch` an empty file for full reward."
            ),
            fix="Parse the output file (CSV/JSON/XLSX/AST) and assert schema, cell values, and invariants.",
            hud_ref="HUD QA Rubric: False Positives",
        )

    # HUD-QC-005: LLMJudgeGrader.grade(weight < 0) drops <criterion_type>negative</criterion_type>
    if neg_judge_grade_line is not None:
        add_finding(
            rule_id="HUD-QC-005",
            title="LLMJudgeGrader.grade(weight<0) drops <criterion_type>negative</criterion_type>",
            category="false_negative",
            severity="high",
            line=neg_judge_grade_line,
            explanation=(
                f"On hud==0.6.26, `Grader.grade(weight={neg_judge_weight})` strips `weight` before calling "
                "`LLMJudgeGrader.compute_score()`, silently sending `<criterion_type>positive</criterion_type>` "
                "for penalty criteria."
            ),
            fix="Apply the Bug 1A patch on `LLMJudgeGrader.grade()` and pass `criterion_type='negative'`.",
            hud_ref="hud==0.6.26 hud/graders/base.py + judge.py (Bug 1A)",
        )

    # HUD-QC-006: Deprecated negative tuple weights inside LLMJudgeGrader criteria=[(..., -...)]
    if deprecated_tuple_line is not None:
        combine_check["triggers_deprecation"] = True
        add_finding(
            rule_id="HUD-QC-006",
            title="Deprecated negative tuple weight in LLMJudgeGrader criteria",
            category="false_negative",
            severity="medium",
            line=deprecated_tuple_line,
            explanation=(
                f"Negative tuple weight ({deprecated_tuple_weight}) inside `LLMJudgeGrader(..., criteria=[(..., {deprecated_tuple_weight})])` "
                "emits deprecation warnings in v0.6 and will raise in hud v0.7.0."
            ),
            fix="Split penalties into separate `LLMJudgeGrader.grade(weight=..., criterion_type='negative', ...)` subscores inside `combine()`.",
            hud_ref="hud==0.6.26 hud/graders/judge.py (v0.7.0 removal)",
        )

    # HUD-QC-007: combine(...) weight sum != 1.0 ± 0.01 OR uncapped negative penalty < 0
    if combine_weights:
        pos_sum = round(sum(w for w in combine_weights if w > 0), 4)
        neg_sum = round(sum(w for w in combine_weights if w < 0), 4)
        min_reward = max(0.0, neg_sum) if _is_zero_floor_clamped(non_comment_source) else neg_sum
        pos_off = abs(pos_sum - 1.0) > 0.01
        uncapped_neg = min_reward < 0.0
        combine_check["positive_weight_sum"] = pos_sum
        combine_check["negative_weight_sum"] = neg_sum
        combine_check["min_possible_reward"] = round(min_reward, 4)
        if pos_off:
            combine_check["triggers_deprecation"] = True
        if pos_off or uncapped_neg:
            issues: list[str] = []
            if pos_off:
                issues.append(f"positive weights sum to {pos_sum} (expected 1.0 ± 0.01, triggering v0.6 deprecation / v0.7 error)")
            if uncapped_neg:
                issues.append(f"uncapped negative penalty sum ({neg_sum}) can drive Grade.reward to {min_reward} < 0")
            add_finding(
                rule_id="HUD-QC-007",
                title="combine() weight budget or negative floor violation",
                category="rl_signal",
                severity="high",
                line=combine_line,
                explanation=f"combine() misconfiguration: {'; '.join(issues)}.",
                fix="Make positive subgrader weights sum to 1.00 and clamp combined rewards with `max(0.0, grade.reward)`.",
                hud_ref="hud==0.6.26 hud/graders/combine.py",
            )

    # HUD-QC-008: BashGrader without container or POSIX platform guard
    if bash_grader_line is not None and not _POSIX_GUARD_RE.search(non_comment_source):
        add_finding(
            rule_id="HUD-QC-008",
            title="BashGrader without container or POSIX platform guard",
            category="failure_analysis",
            severity="high",
            line=bash_grader_line,
            explanation=(
                "hud==0.6.26 hardcodes `/bin/bash` in `hud/graders/bash.py:39`, raising bare "
                "`FileNotFoundError` when contributors run local evaluations on native Windows."
            ),
            fix="Apply Bug 4 patch (`shutil.which('bash')`) or gate `BashGrader` behind a container `runtime_config`.",
            hud_ref="hud==0.6.26 hud/graders/bash.py:39 (Bug 4)",
        )

    # HUD-QC-009: Fragile stdout string matching or shell=True execution
    stdout_line, stdout_snip = _find_line(lines, _STDOUT_HACK_RE)
    if shell_true_line is not None or stdout_line is not None:
        target_line = shell_true_line if shell_true_line is not None else stdout_line
        add_finding(
            rule_id="HUD-QC-009",
            title="Fragile stdout string matching or shell=True execution",
            category="reward_hacking",
            severity="critical",
            line=target_line,
            snippet=None if shell_true_line is not None else stdout_snip,
            explanation=(
                "Checking `'passed' in stdout` or executing with `shell=True` lets an agent print fake "
                "test output or inject shell metacharacters to spoof a passing grade."
            ),
            fix="Run subprocesses with `shell=False` and parse structured JUnit XML (`--junitxml`) plus return code.",
            hud_ref="HUD Issue #736",
        )

    # HUD-QC-010: Prompt/grader leakage or format mismatch
    leak_line, _ = _find_line(lines, _PROMPT_LEAK_RE, skip_comments=False)
    has_iso_date = bool(re.search(r"YYYY-MM-DD|%Y-%m-%d", source))
    has_us_date = bool(re.search(r"MM/DD/YYYY|%m/%d/%Y", source))
    has_date_mismatch = has_iso_date and has_us_date
    if leak_line is not None or has_date_mismatch or json_loads_without_prompt_hint_line is not None:
        if leak_line is not None:
            title = "Prompt leaks ground-truth answer or hidden test patch"
            line_no = leak_line
            expl = "Embedding ground-truth targets or `test_patch` into setup prompts collapses benchmark difficulty."
            fix = "Keep ground-truth fixtures and test patches strictly inside the verifier evaluation phase."
        elif has_date_mismatch:
            title = "Prompt and grader specify conflicting output formats (YYYY-MM-DD vs MM/DD/YYYY)"
            line_no, _ = _find_line(lines, re.compile(r"MM/DD/YYYY|%m/%d/%Y|YYYY-MM-DD|%Y-%m-%d"), skip_comments=False)
            expl = "Prompt and grader expect incompatible date formats (`YYYY-MM-DD` vs `MM/DD/YYYY`), causing systematic false negatives."
            fix = "Standardize a single canonical format (ISO 8601 `YYYY-MM-DD`) across both prompt and grader."
        else:
            title = "Prompt omits JSON format required by grader (`json.loads`)"
            line_no = json_loads_without_prompt_hint_line
            expl = "Grader parses the agent's answer with `json.loads()`, but the yielded prompt never requests JSON."
            fix = "Document the exact JSON schema and output contract in the task prompt."
        add_finding(
            rule_id="HUD-QC-010",
            title=title,
            category="prompt_alignment",
            severity="medium",
            line=line_no,
            explanation=expl,
            fix=fix,
            hud_ref="HUD QA Rubric: Prompt-Grader Alignment",
        )

    # HUD-QC-011: Workspace isolation disabled or Task.verifier shares actor runtime
    if require_isolation_false_line is not None or shared_verifier_line is not None:
        is_no_iso = require_isolation_false_line is not None
        add_finding(
            rule_id="HUD-QC-011",
            title=(
                "Workspace isolation explicitly disabled (require_isolation=False)"
                if is_no_iso
                else "Task verifier shares actor runtime without separate runtime_config"
            ),
            category="reward_hacking",
            severity="high",
            line=require_isolation_false_line if is_no_iso else shared_verifier_line,
            explanation=(
                "Sharing the actor filesystem or runtime with the verifier allows the agent to tamper "
                "with grading state, environment variables, or monkey-patch grader modules."
            ),
            fix="Set `require_isolation=True` and isolate `Task.verifier` with its own `runtime_config`.",
            hud_ref="HUD v0.6 Two-Host Verifier Isolation",
        )

    # HUD-QC-012: Task.slug 32-bit SHA1 collision risk at scale
    if estimated_rows >= 10_000:
        task_line, _ = _find_line(lines, re.compile(r"\b(?:Task|@env\.(?:scenario|template)|slug)\b"))
        add_finding(
            rule_id="HUD-QC-012",
            title=f"Task.slug 32-bit SHA1 collision risk ({slug_risk['collision_probability'] * 100:.2f}% at {estimated_rows:,} rows)",
            category="platform_limits",
            severity="medium",
            line=task_line,
            snippet=_line_snippet(lines, task_line) or f"estimated_rows={estimated_rows}",
            explanation=(
                "HUD v0.6 truncates default `Task.slug` hashes to 8 hex characters (32 bits). By the birthday "
                "paradox, collision probability exceeds 1.16% at 10,000 rows and reaches 100% at 1.9M rows (Issue #806)."
            ),
            fix="Pass explicit deterministic unique `slug=` values (e.g. 16+ hex chars or dataset row IDs).",
            hud_ref="HUD Issue #806 / hud/eval/task.py:35-48",
        )

    return _finalize_audit_report(findings, combine_check, slug_risk)


def _finalize_audit_report(
    findings: list[dict[str, Any]],
    combine_check: dict[str, Any],
    slug_risk: dict[str, Any],
) -> dict[str, Any]:
    counts: dict[str, int] = {"critical": 0, "high": 0, "medium": 0, "info": 0}
    deduction = 0
    for f in findings:
        sev = f["severity"]
        counts[sev] = counts.get(sev, 0) + 1
        deduction += _SEVERITY_PENALTY.get(sev, 0)
    score = max(0, min(100, 100 - deduction))
    letter_grade = _letter_grade_for(score)
    ship_decision = _ship_decision_for(score, counts["critical"], counts["high"])
    findings_sorted = sorted(findings, key=lambda f: f["rule_id"])
    return {
        "score": score,
        "letter_grade": letter_grade,
        "ship_decision": ship_decision,
        "finding_count_by_severity": counts,
        "findings": findings_sorted,
        "combine_check": combine_check,
        "slug_collision_risk": slug_risk,
    }


# ---------------------------------------------------------------------------
# OTel Trace JSONL X-Ray (`~/.hud/traces/*.jsonl`) + Issue #836 + GRPO
# ---------------------------------------------------------------------------


def _parse_iso_ms(ts: str | None) -> float | None:
    if not ts or not isinstance(ts, str):
        return None
    try:
        normalized = ts[:-1] + "+00:00" if ts.endswith("Z") else ts
        return datetime.fromisoformat(normalized).timestamp() * 1000.0
    except ValueError:
        return None


def _count_media_in_payload(obj: Any) -> tuple[int, int, int]:
    """Return `(image_count, tool_call_count, file_count)` from a span payload."""
    images = 0
    tool_calls = 0
    files = 0

    def walk(x: Any) -> None:
        nonlocal images, tool_calls, files
        if isinstance(x, dict):
            if x.get("type") == "image":
                images += 1
            elif x.get("type") == "resource":
                files += 1
            if isinstance(x.get("tool_calls"), list):
                tool_calls += len(x["tool_calls"])
            if "tool_call" in x and isinstance(x["tool_call"], dict):
                tool_calls += 1
            for v in x.values():
                if isinstance(v, (dict, list)):
                    walk(v)
        elif isinstance(x, list):
            for item in x:
                if isinstance(item, (dict, list)):
                    walk(item)

    walk(obj)
    return images, tool_calls, files


def _expand_trace_paths(paths: list[Path] | list[str] | Path | str) -> list[Path]:
    if isinstance(paths, (str, Path)):
        raw_list = [Path(paths)]
    else:
        raw_list = [Path(p) for p in paths]
    expanded: list[Path] = []
    for p in raw_list:
        if p.is_dir():
            expanded.extend(sorted(p.glob("*.jsonl")))
        else:
            expanded.append(p)
    return expanded


def _check_limit(
    warnings_out: list[dict[str, Any]],
    *,
    code: str,
    value: int,
    limit: int,
    metric_label: str,
    limit_label: str,
    trace_id: str,
) -> None:
    ratio = value / float(limit) if limit > 0 else 0.0
    if ratio >= 1.0:
        warnings_out.append(
            {
                "code": code,
                "severity": "critical",
                "trace_id": trace_id,
                "message": f"Trace {trace_id[:12]} exceeded {metric_label} limit ({value:,} >= {limit_label}).",
                "metric": f"{value:,}",
                "limit": limit_label,
            }
        )
    elif ratio >= 0.75:
        warnings_out.append(
            {
                "code": code,
                "severity": "high",
                "trace_id": trace_id,
                "message": f"Trace {trace_id[:12]} reached {ratio * 100:.1f}% of {metric_label} limit ({limit_label}).",
                "metric": f"{value:,}",
                "limit": limit_label,
            }
        )


def analyze_trace_jsonl(paths: list[Path] | list[str] | Path | str) -> dict[str, Any]:
    """Parse HUD OTel trace JSONL file(s), compute #836 crash-adjusted metrics, GRPO stats, and limit warnings."""
    files = _expand_trace_paths(paths)
    spans_by_trace: dict[str, list[tuple[dict[str, Any], int]]] = defaultdict(list)

    for file_path in files:
        raw_text = file_path.read_text(encoding="utf-8")
        for line in raw_text.splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            line_bytes = len(stripped.encode("utf-8"))
            span = json.loads(stripped)
            attrs = span.get("attributes") or {}
            trace_id = str(attrs.get("hud.task_run_id") or span.get("trace_id") or file_path.stem)
            spans_by_trace[trace_id].append((span, line_bytes))

    traces_out: list[dict[str, Any]] = []
    all_warnings: list[dict[str, Any]] = []

    for trace_id, span_entries in spans_by_trace.items():
        root_span: dict[str, Any] | None = None
        step_count = 0
        tool_call_count = 0
        image_count = 0
        file_count = 0
        total_bytes = 0
        max_step_bytes = 0
        has_mcp_idle_drop = False
        min_start_ms: float | None = None
        max_end_ms: float | None = None
        latest_step_error: str | None = None
        eval_step_result: dict[str, Any] | None = None

        for span, nbytes in span_entries:
            total_bytes += nbytes
            attrs = span.get("attributes") or {}
            schema = attrs.get("hud.schema")
            payload = attrs.get("hud.payload") if isinstance(attrs.get("hud.payload"), dict) else {}

            s_ms = _parse_iso_ms(span.get("start_time"))
            e_ms = _parse_iso_ms(span.get("end_time"))
            if s_ms is not None:
                min_start_ms = s_ms if min_start_ms is None else min(min_start_ms, s_ms)
            if e_ms is not None:
                max_end_ms = e_ms if max_end_ms is None else max(max_end_ms, e_ms)

            status_msg = span.get("status_message")
            if isinstance(status_msg, str) and _MCP_DROP_RE.search(status_msg):
                has_mcp_idle_drop = True

            if schema == "hud.trace.v1" or span.get("name") == "trace":
                root_span = span
            else:
                if schema == "hud.step.v1" or str(span.get("name", "")).startswith("step."):
                    step_count += 1
                    max_step_bytes = max(max_step_bytes, nbytes)
                    if payload.get("source") == "tool":
                        tool_call_count += 1
                    step_err = payload.get("error")
                    if isinstance(step_err, str) and step_err:
                        latest_step_error = step_err
                        if _MCP_DROP_RE.search(step_err):
                            has_mcp_idle_drop = True
                    tc = payload.get("task_call")
                    if isinstance(tc, dict) and tc.get("phase") == "evaluate" and isinstance(tc.get("result"), dict):
                        eval_step_result = tc["result"]
                elif schema == "hud.filetracking.v1":
                    file_count += 1

                imgs, tcs, fls = _count_media_in_payload(payload)
                image_count += imgs
                tool_call_count += tcs
                file_count += fls

        root_payload = (
            root_span.get("attributes", {}).get("hud.payload", {})
            if root_span is not None and isinstance(root_span.get("attributes"), dict)
            else {}
        )
        if not isinstance(root_payload, dict):
            root_payload = {}

        eval_result = root_payload.get("evaluation_result")
        if not isinstance(eval_result, dict):
            eval_result = eval_step_result

        status = str(root_payload.get("status") or ("error" if latest_step_error else "completed"))
        error = root_payload.get("error") or latest_step_error
        stop_reason = root_payload.get("stop_reason")
        if isinstance(error, str) and _MCP_DROP_RE.search(error):
            has_mcp_idle_drop = True

        is_error = status == "error" or (root_span is not None and root_span.get("status_code") == "ERROR")
        if eval_result is None:
            grade_is_error = True
            reward = float(root_payload.get("reward", 0.0) or 0.0)
        else:
            grade_is_error = bool(eval_result.get("isError") or eval_result.get("is_error"))
            raw_score = root_payload.get("reward")
            if raw_score is None:
                raw_score = eval_result.get("score", eval_result.get("reward", 0.0))
            reward = float(raw_score or 0.0)

        failed_mid_run = is_error and not grade_is_error

        subscores_out: list[dict[str, Any]] = []
        raw_subs = eval_result.get("subscores") if isinstance(eval_result, dict) else None
        if isinstance(raw_subs, list):
            for s in raw_subs:
                if isinstance(s, dict):
                    subscores_out.append(
                        {
                            "name": str(s.get("name", "")),
                            "value": float(s.get("value", 0.0)),
                            "weight": float(s.get("weight", 1.0)),
                            "reason": (s.get("info") or {}).get("reason") if isinstance(s.get("info"), dict) else None,
                        }
                    )

        duration_ms = round(max(0.0, max_end_ms - min_start_ms), 2) if (min_start_ms is not None and max_end_ms is not None) else 0.0

        trace_warnings: list[dict[str, Any]] = []
        _check_limit(
            trace_warnings,
            code="HUD-LIM-TRACE-500MB",
            value=total_bytes,
            limit=HUD_LIMIT_TRACE_BYTES,
            metric_label="trace size",
            limit_label="500 MB",
            trace_id=trace_id,
        )
        _check_limit(
            trace_warnings,
            code="HUD-LIM-STEP-25MB",
            value=max_step_bytes,
            limit=HUD_LIMIT_STEP_BYTES,
            metric_label="step payload size",
            limit_label="25 MB/step",
            trace_id=trace_id,
        )
        _check_limit(
            trace_warnings,
            code="HUD-LIM-IMAGES-500",
            value=image_count,
            limit=HUD_LIMIT_IMAGES_PER_TRACE,
            metric_label="image count",
            limit_label="500 images",
            trace_id=trace_id,
        )
        _check_limit(
            trace_warnings,
            code="HUD-LIM-QA-64MIB",
            value=total_bytes,
            limit=HUD_LIMIT_QA_READ_CAP_BYTES,
            metric_label="QA trace read cap",
            limit_label="64 MiB",
            trace_id=trace_id,
        )
        if has_mcp_idle_drop:
            trace_warnings.append(
                {
                    "code": "HUD-LIM-MCP-IDLE",
                    "severity": "high",
                    "trace_id": trace_id,
                    "message": f"Trace {trace_id[:12]} shows an MCP idle disconnect or transport drop.",
                    "metric": "transport_drop",
                    "limit": "stable MCP session",
                }
            )
        all_warnings.extend(trace_warnings)

        traces_out.append(
            {
                "trace_id": trace_id,
                "job_id": root_payload.get("job_id"),
                "group_id": root_payload.get("group_id"),
                "task_slug": str(root_payload.get("task_slug") or "unknown-task"),
                "model": root_payload.get("model"),
                "status": status,
                "reward": reward,
                "error": error,
                "stop_reason": stop_reason,
                "is_error": is_error,
                "grade_is_error": grade_is_error,
                "failed_mid_run": failed_mid_run,
                "step_count": step_count,
                "tool_call_count": tool_call_count,
                "image_count": image_count,
                "file_count": file_count,
                "total_bytes": total_bytes,
                "max_step_bytes": max_step_bytes,
                "duration_ms": duration_ms,
                "has_mcp_idle_drop": has_mcp_idle_drop,
                "subscores": subscores_out,
                "warnings": trace_warnings,
            }
        )

    # Job-level #836 aggregation
    graded_traces = [t for t in traces_out if not t["grade_is_error"]]
    completed_traces = [t for t in traces_out if not t["is_error"] and not t["grade_is_error"]]
    failed_mid_run_traces = [t for t in traces_out if t["failed_mid_run"]]
    grade_error_traces = [t for t in traces_out if t["grade_is_error"]]

    reported_job_reward = (
        sum(t["reward"] for t in graded_traces) / len(graded_traces) if graded_traces else 0.0
    )
    clean_job_reward = (
        sum(t["reward"] for t in completed_traces) / len(completed_traces) if completed_traces else None
    )
    reward_bias_delta = (
        reported_job_reward - clean_job_reward if clean_job_reward is not None else 0.0
    )

    # GRPO group statistics
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for t in traces_out:
        key = str(t["group_id"] or t["task_slug"])
        grouped[key].append(t)

    groups_out: list[dict[str, Any]] = []
    healthy_groups = 0
    for gkey, members in grouped.items():
        g_graded = [m for m in members if not m["grade_is_error"]]
        g_clean = [m for m in members if not m["is_error"] and not m["grade_is_error"]]
        g_mid_fail = sum(1 for m in members if m["failed_mid_run"])
        g_grade_err = sum(1 for m in members if m["grade_is_error"])

        raw_vals = [m["reward"] for m in g_graded]
        raw_mean = sum(raw_vals) / len(raw_vals) if raw_vals else 0.0
        raw_std = _pop_std(raw_vals, raw_mean) if raw_vals else 0.0

        clean_vals = [m["reward"] for m in g_clean]
        clean_mean = sum(clean_vals) / len(clean_vals) if clean_vals else None
        clean_std = _pop_std(clean_vals, clean_mean) if (clean_vals and clean_mean is not None) else None

        dead_gradient = clean_std is None or clean_std < 1e-9

        if g_mid_fail > 0:
            signal_status = "crash_tainted"
        elif clean_mean is not None and clean_std is not None and clean_std < 1e-9 and abs(clean_mean) < 1e-9:
            signal_status = "dead_all_zero"
        elif clean_mean is not None and clean_std is not None and clean_std < 1e-9 and abs(clean_mean - 1.0) < 1e-9:
            signal_status = "dead_all_one"
        elif clean_std is None or clean_std < 0.05:
            signal_status = "low_variance"
        else:
            signal_status = "healthy_gradient"

        passes_hard_bar = (
            signal_status == "healthy_gradient"
            and clean_mean is not None
            and 0.0 < clean_mean < 1.0
        )
        if signal_status == "healthy_gradient":
            healthy_groups += 1

        advantages = []
        for m in members:
            r = m["reward"]
            raw_adv = ((r - raw_mean) / raw_std) if raw_std > 1e-12 else 0.0
            if m["failed_mid_run"] or m["grade_is_error"] or clean_mean is None:
                clean_adv: float | None = None
            elif clean_std is not None and clean_std > 1e-12:
                clean_adv = (r - clean_mean) / clean_std
            else:
                clean_adv = 0.0
            advantages.append(
                {
                    "trace_id": m["trace_id"],
                    "reward": r,
                    "failed_mid_run": m["failed_mid_run"],
                    "raw_advantage": round(raw_adv, 6),
                    "clean_advantage": round(clean_adv, 6) if clean_adv is not None else None,
                }
            )

        groups_out.append(
            {
                "group_key": gkey,
                "task_slug": members[0]["task_slug"],
                "group_id": members[0]["group_id"],
                "total_rollouts": len(members),
                "clean_rollouts": len(g_clean),
                "failed_mid_run_count": g_mid_fail,
                "grade_error_count": g_grade_err,
                "raw_mean": round(raw_mean, 6),
                "clean_mean": round(clean_mean, 6) if clean_mean is not None else None,
                "raw_std": round(raw_std, 6),
                "clean_std": round(clean_std, 6) if clean_std is not None else None,
                "dead_gradient": dead_gradient,
                "signal_status": signal_status,
                "passes_hard_bar": passes_hard_bar,
                "advantages": advantages,
            }
        )

    effective_signal_ratio = (healthy_groups / len(groups_out)) if groups_out else 0.0

    return {
        "total_traces": len(traces_out),
        "completed_count": len(completed_traces),
        "failed_mid_run_count": len(failed_mid_run_traces),
        "grade_error_count": len(grade_error_traces),
        "reported_job_reward": round(reported_job_reward, 6),
        "reported_job_errors_count": len(grade_error_traces),
        "clean_job_reward": round(clean_job_reward, 6) if clean_job_reward is not None else None,
        "reward_bias_delta": round(reward_bias_delta, 6),
        "effective_signal_ratio": round(effective_signal_ratio, 6),
        "groups": groups_out,
        "traces": traces_out,
        "warnings": all_warnings,
    }


def _pop_std(values: list[float], mean: float) -> float:
    if not values:
        return 0.0
    var = sum((v - mean) ** 2 for v in values) / len(values)
    return math.sqrt(max(0.0, var))


# ---------------------------------------------------------------------------
# Leaderboard Monotonicity Auditor & Unbiased pass@k Estimator
# ---------------------------------------------------------------------------


def unbiased_pass_at_k(n: int, c: int, k: int) -> float | None:
    """Exact Chen et al. unbiased pass@k estimator: `1 - C(n - c, k) / C(n, k)`.

    Returns `None` when inputs are invalid (`k > n`, `c > n`, `c < 0`, `n <= 0`, or `k <= 0`).
    """
    if n <= 0 or k <= 0 or c < 0 or c > n or k > n:
        return None
    if n - c < k:
        return 1.0
    return 1.0 - (math.comb(n - c, k) / math.comb(n, k))


def _row_num(row: dict[str, Any], *keys: str) -> float | None:
    for key in keys:
        if key in row and row[key] is not None:
            return float(row[key])
    return None


def audit_leaderboard(rows: list[dict[str, Any]], min_coverage: float = 0.8) -> list[dict[str, Any]]:
    """Audit leaderboard rows for Best@k monotonicity inversions, low coverage, and unbalanced support."""
    anomalies: list[dict[str, Any]] = []

    for row in rows:
        model = str(row.get("model", "unknown"))
        avg = _row_num(row, "average", "avg")
        best3 = _row_num(row, "best_at_3", "bestAt3", "best@3")
        best5 = _row_num(row, "best_at_5", "bestAt5", "best@5")
        best10 = _row_num(row, "best_at_10", "bestAt10", "best@10")
        runs = _row_num(row, "runs", "completed_runs")
        total_tasks = _row_num(row, "total_tasks", "totalTasks")

        # 1. Best@5 < Best@3 inversion
        if best3 is not None and best5 is not None and best5 < best3 - 1e-9:
            delta = round(best5 - best3, 1)
            anomalies.append(
                {
                    "model": model,
                    "type": "best5_lt_best3",
                    "severity": "critical",
                    "delta_pp": delta,
                    "summary": f"Monotonicity violation: Best@5 ({best5:.1f}%) < Best@3 ({best3:.1f}%) [{delta:+.1f} pp]",
                    "detail": (
                        "On a fixed task support, Best@5 >= Best@3 is mathematically guaranteed. "
                        f"{model} has unbalanced per-task rollout counts across k buckets."
                    ),
                }
            )

        # 2. Best@5 < Avg inversion
        if avg is not None and best5 is not None and best5 < avg - 1e-9:
            delta = round(best5 - avg, 1)
            anomalies.append(
                {
                    "model": model,
                    "type": "best5_lt_avg",
                    "severity": "critical",
                    "delta_pp": delta,
                    "summary": f"Impossible Best@5 < Average: Best@5 ({best5:.1f}%) < Avg ({avg:.1f}%) [{delta:+.1f} pp]",
                    "detail": (
                        "The maximum of 5 samples cannot be below the overall mean on identical tasks; "
                        "hard tasks were retried to n>=5 while easier tasks stopped at n<5."
                    ),
                }
            )

        # 3. Best@10 < Best@5 inversion
        if best5 is not None and best10 is not None and best10 < best5 - 1e-9:
            delta = round(best10 - best5, 1)
            anomalies.append(
                {
                    "model": model,
                    "type": "best5_lt_best3",
                    "severity": "critical",
                    "delta_pp": delta,
                    "summary": f"Monotonicity violation: Best@10 ({best10:.1f}%) < Best@5 ({best5:.1f}%) [{delta:+.1f} pp]",
                    "detail": "Monotonicity violation between Best@5 and Best@10 due to unmatched task support.",
                }
            )

        # 4. Low benchmark coverage
        if total_tasks is not None and total_tasks > 0 and runs is not None:
            if runs < total_tasks * min_coverage - 1e-9:
                coverage_pct = (runs / total_tasks) * 100.0
                anomalies.append(
                    {
                        "model": model,
                        "type": "low_coverage",
                        "severity": "high",
                        "delta_pp": None,
                        "summary": f"Under-covered leaderboard entry: {int(runs)}/{int(total_tasks)} runs ({coverage_pct:.1f}% < {min_coverage * 100:.0f}% bar)",
                        "detail": (
                            f"{model} is ranked despite completing only {int(runs)} runs across "
                            f"{int(total_tasks)} tasks ({coverage_pct:.1f}% single-pass coverage)."
                        ),
                    }
                )

            # 5. Unbalanced rollout budget for reported Best@5
            if best5 is not None and runs < 5.0 * total_tasks:
                max_tasks_at_5 = int(runs // 5)
                anomalies.append(
                    {
                        "model": model,
                        "type": "unbalanced_k",
                        "severity": "medium",
                        "delta_pp": None,
                        "summary": (
                            f"Unbalanced Best@5 support: {int(runs)} runs < {int(5 * total_tasks)} needed for full 5x coverage"
                        ),
                        "detail": (
                            f"With {int(runs)} total runs across {int(total_tasks)} tasks, at most {max_tasks_at_5} tasks "
                            "have n >= 5 rollouts. Best@5 averages over a strict subset."
                        ),
                    }
                )

    return anomalies


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="hud-qc-xray",
        description="HUD Environment QC Auditor, OTel Trace X-Ray (#836 + GRPO), and Leaderboard Auditor.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_env = sub.add_parser("audit-env", help="Static AST/regex QC audit of a HUD Python env/grader file.")
    p_env.add_argument("file", type=Path, help="Path to Python environment or grader file.")
    p_env.add_argument("--estimated-rows", type=int, default=100, help="Estimated taskset row count for slug risk.")
    p_env.add_argument("--json", action="store_true", dest="as_json", help="Emit structured JSON output.")
    p_env.add_argument("--fail-on-block", action="store_true", help="Exit 2 when ship decision is BLOCK.")

    p_traces = sub.add_parser("audit-traces", help="Analyze HUD local OTel trace JSONL file(s) or directory.")
    p_traces.add_argument("paths", nargs="+", type=Path, help="One or more .jsonl files or trace directories.")
    p_traces.add_argument("--json", action="store_true", dest="as_json", help="Emit structured JSON output.")

    p_lb = sub.add_parser("audit-leaderboard", help="Audit a leaderboard JSON file for Best@k monotonicity/coverage bugs.")
    p_lb.add_argument("file", type=Path, help="Path to JSON file containing a list of leaderboard rows (or {'rows': [...]}).")
    p_lb.add_argument("--min-coverage", type=float, default=0.8, help="Minimum fraction of tasks required (default: 0.8).")
    p_lb.add_argument("--json", action="store_true", dest="as_json", help="Emit structured JSON output.")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if args.command == "audit-env":
        if not args.file.is_file():
            print(f"error: file not found: {args.file}", file=sys.stderr)
            return 1
        report = audit_env_source(args.file.read_text(encoding="utf-8"), estimated_rows=args.estimated_rows)
        if args.as_json:
            print(json.dumps(report, indent=2))
        else:
            print(
                f"HUD QC Audit: {args.file.name} | Score {report['score']}/100 "
                f"({report['letter_grade']}) | Decision: {report['ship_decision']}"
            )
            for f in report["findings"]:
                loc = f"L{f['line']}" if f["line"] else "L-"
                print(f"  [{f['severity'].upper():8s}] {f['rule_id']} ({loc}): {f['title']}")
        if args.fail_on_block and report["ship_decision"] == "BLOCK":
            return 2
        return 0

    if args.command == "audit-traces":
        missing = [p for p in args.paths if not p.exists()]
        if missing:
            print(f"error: path not found: {missing[0]}", file=sys.stderr)
            return 1
        report = analyze_trace_jsonl(args.paths)
        if args.as_json:
            print(json.dumps(report, indent=2))
        else:
            print(
                f"HUD Trace X-Ray | traces={report['total_traces']} completed={report['completed_count']} "
                f"failed_mid_run={report['failed_mid_run_count']} grade_errors={report['grade_error_count']}"
            )
            print(
                f"  Job.reward (unpatched)={report['reported_job_reward']:.4f} | "
                f"Job.clean_reward={report['clean_job_reward']} | "
                f"bias_delta={report['reward_bias_delta']:+.4f}"
            )
            for g in report["groups"]:
                print(
                    f"  Group {g['group_key']} ({g['task_slug']}): status={g['signal_status']} "
                    f"raw_mean={g['raw_mean']:.3f} clean_mean={g['clean_mean']} dead_gradient={g['dead_gradient']}"
                )
        return 0

    if args.command == "audit-leaderboard":
        if not args.file.is_file():
            print(f"error: file not found: {args.file}", file=sys.stderr)
            return 1
        payload = json.loads(args.file.read_text(encoding="utf-8"))
        rows = payload["rows"] if isinstance(payload, dict) and "rows" in payload else payload
        if not isinstance(rows, list):
            print("error: leaderboard JSON must be a list of rows or an object with a 'rows' list", file=sys.stderr)
            return 1
        anomalies = audit_leaderboard(rows, min_coverage=args.min_coverage)
        if args.as_json:
            print(json.dumps({"rows_audited": len(rows), "anomalies": anomalies}, indent=2))
        else:
            print(f"HUD Leaderboard Audit: {len(rows)} rows, {len(anomalies)} anomalies")
            for a in anomalies:
                print(f"  [{a['severity'].upper():8s}] {a['model']} ({a['type']}): {a['summary']}")
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
