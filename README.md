# hud-qc-xray

**Live workbench:** https://roboht.github.io/hud-qc-xray/

A deterministic, zero-LLM preflight QC workbench, local `~/.hud/traces/*.jsonl` GRPO signal X-ray, live `SheetBench-50` leaderboard monotonicity auditor, 64-case adversarial eval harness, standalone Python CLI, and zero-fuzz patch bundle verified directly against [`hud-evals/hud-python`](https://github.com/hud-evals/hud-python) (`hud==0.6.26`).

![hud-qc-xray live workbench](docs/uat/01-trace-grpo-xray.png)

## Why I built this

While running `hud==0.6.26` locally (Python 3.12 via `uv`, `LocalRuntime`, `NoopAgent`, `LLMJudgeGrader`, `combine()`, `Taskset.run`, `BashGrader`) and inspecting HUD's live web platform (`hud.ai` — `SheetBench-50`, `Terminal-Bench 4`, `flask-coding`, `file-analysis`, `QA Agents`), I hit two unreported grading bugs in `hud/graders/judge.py`, reproduced two open SDK issues (`#836`, `#875`) plus a Windows `BashGrader` crash, and found a live non-monotonic `Best@k` inversion on `hud.ai`'s public `SheetBench-50` leaderboard:

| Finding | Target (`hud==0.6.26` / `hud.ai`) | Live Unpatched Behavior (Verified 2026-12-21) | Patched / Fixed Behavior |
| --- | --- | --- | --- |
| **Bug 1A (New)** | `hud/graders/judge.py` + `base.py` | Following HUD's own v0.7 deprecation warning (`LLMJudgeGrader.grade(weight=-0.5, criteria=[...])` inside `combine()`) sends **`<criterion_type>positive</criterion_type>`** instead of `negative`, disabling `_SYSTEM_PROMPT`'s anti-warning rule | Overrides `LLMJudgeGrader.grade()` to forward `criterion_type="negative"` when `weight < 0` and adds explicit `criterion_type` parameter on `compute_score()` |
| **Bug 1B (New)** | `hud/graders/judge.py:152` (`_parse_verdict`) | `_parse_verdict("Verdict: MET (not UNMET)")` returns **`False`** because `_VERDICT.findall()` collects `['', 'UN']` and evaluates `not any(negations)` | Matches labeled verdict (`verdict/status/criterion_status`) and strips contrastive disclaimers (`(not UNMET)`) so both `"Verdict: MET (not UNMET)"` and `"The criterion is MET, definitely not UNMET."` return `True` |
| **Issue #836** | `hud/eval/job.py:53` (`Job.errors` / `Job.reward`) | In a 3-rollout GRPO group (`1.0 ok`, `1.0 Gateway 403 crash`, `0.0 context-overflow crash`), **`len(job.errors) == 0`** while `job.reward == 0.6667` mixes infra failures into reward | Adds `Job.failed_mid_run` (len `2`), `Job.completed` (len `1`), and `Job.clean_reward` (`1.0`), isolating infrastructure crashes from model scores and RL advantages |
| **Issue #875** | `docs/v6/cookbooks/coding-agent.mdx` | Agent drops a 4-line root `conftest.py` (`call.excinfo = None`); broken parser (`1 failed, 1 passed` -> `0.5`) scores **`rc=0 \| 2 passed in 0.02s`** (`1.0`) | Hardens `test_command` to `pytest -q -o addopts= --noconftest`, restoring `rc=1 \| 1 failed, 1 passed in 0.25s` even with malicious `conftest.py` and `pyproject.toml` `addopts` |
| **Windows Crash** | `hud/graders/bash.py:33` (`BashGrader`) | Hardcodes `"/bin/bash"`, raising unhandled `FileNotFoundError` on native Windows (contradicting FAQ docs) | Resolves `shutil.which("bash") or "/bin/bash"` and raises an actionable `RuntimeError` when bash is unavailable |
| **SheetBench-50 Live** | `hud.ai/tasksets/c469abac-.../leaderboard` | **GPT 6.1 Sol** (`174 runs`): `Avg 55.7%`, `Best@3 62.4%`, **`Best@5 45.1%` (-17.3 pp drop)**; **Gemini 3.8 Flash** (`165 runs`): `Best@3 58.7%` -> **`Best@5 57.4%`**; **Hy4 Flash** (`2 runs`, `4%` coverage) ranked `#10` | Matched-support `Best@k`, Chen et al. unbiased hypergeometric `pass@k`, and task-coverage gating (`>=80%`) eliminate adaptive-retry subset inversions |

## What is in the live workbench

1. **Trace & GRPO X-Ray:** Drop any local `~/.hud/traces/*.jsonl` file (preloaded with 4 bundles, including our verbatim local `hud==0.6.26` capture `d3e997194623452b939389d7a300918e.jsonl`). Separates `completed` vs `failed_mid_run` (`#836`), computes per-group GRPO mean/std/normalized advantage and dead-gradient flags (`all-0`, `all-1`, low-variance), checks HUD's `<=50%` frontier Hard bar, inspects OTel `hud.step.v1` / `hud.trace.v1` spans, and checks platform caps (`500 MB` trace, `25 MB` step, `500` images, `64 MiB` QA read cap from `rua#89`, `5s` MCP idle drop `#912`).
2. **Zero-LLM Env & Rubric QC:** Deterministic static preflight auditor (12 rules, `HUD-QC-001`..`HUD-QC-012`) for HUD v0.6 `@env.template` Python files, `combine()` weight trees, `Task.slug` 32-bit birthday collisions (`#806`), plus live interactive playgrounds for `LLMJudgeGrader` Bugs 1A/1B and the `#875` `conftest.py` + `pyproject.toml addopts` hijack.
3. **SheetBench-50 Live Audit:** Audits all 10 live models captured from `hud.ai` on 2026-12-21 with an interactive coverage-threshold control, paired with a seeded Monte Carlo adaptive-retry simulator comparing naive subset `Best@k` against Matched-Support `Best@k` and exact unbiased hypergeometric `pass@k`.
4. **64 Evals & Patches:** Runs 64 deterministic eval cases (16 per category) live in the browser alongside copyable zero-fuzz unified diffs in [`patches/hud-0.6.26-fixes.patch`](patches/hud-0.6.26-fixes.patch).

## Standalone Python CLI (zero dependencies)

[`python/hud_qc_xray.py`](python/hud_qc_xray.py) uses only the Python standard library (`ast`, `json`, `math`, `re`) so environment authors and DataVendor suppliers can run preflight QC offline before spending hosted credits:

```bash
python python/hud_qc_xray.py audit-env path/to/env.py --rows 10000
python python/hud_qc_xray.py audit-traces ~/.hud/traces --json
python python/hud_qc_xray.py audit-leaderboard sheetbench50.json
```

## Verification & testing

- **TypeScript + Browser Eval Suite (`npm test`):** `8/8` Vitest suites (`64/64` deterministic eval cases) passing in `153ms`; strict `tsc --noEmit && vite build` clean.
- **Python Live Verification against `hud==0.6.26` (`pytest python/test_hud_patches.py -v`):** `30/30` tests passing against real installed `hud==0.6.26`, including zero-fuzz application of `patches/hud-0.6.26-fixes.patch` onto temporary copies of installed SDK modules, real `LocalRuntime` + `Taskset.run` Issue #836 traces, real subprocess `pytest` Issue #875 `conftest.py` hijack reproduction and fix, and stdlib CLI tests.
- **Live End-to-End UAT:** Verified every tab, preset switcher, interactive bug simulator, slider, JSONL parser, eval runner, and copyable patch flow on the deployed GitHub Pages URL (`docs/uat/`).

## Scope & honest limits

- The web workbench runs our deterministic TypeScript QC, trace, and estimator engines client-side so reviewers can drag-and-drop local `~/.hud/traces/*.jsonl` files and audit `env.py` snippets with zero login or API key.
- The Python patch suite was verified live against `hud==0.6.26` locally (`LocalRuntime`, `Taskset.run`, `LLMJudgeGrader`, `BashGrader`, subprocess `pytest`); hosted HUD EC2/Modal cloud builders and paid hosted QA agent runs were not executed.
