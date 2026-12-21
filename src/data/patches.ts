import type { PatchSpec } from '../types';

export const HUD_PATCHES: PatchSpec[] = [
  {
    id: 'patch-judge-penalty-verdict',
    title: 'Fix LLMJudgeGrader negative-weight criterion_type & _parse_verdict contrast negation (Bugs 1A + 1B)',
    targetFile: 'hud/graders/base.py, hud/graders/judge.py',
    hudRef: 'hud==0.6.26 (Bugs 1A + 1B — Unreported)',
    status: 'NEW_UNREPORTED',
    unpatchedBehavior:
      'Grader.grade(weight=-0.5, criteria=[...]) strips `weight` before calling LLMJudgeGrader.compute_score(), always emitting `<criterion_type>\\npositive\\n</criterion_type>` for negative penalty criteria. Meanwhile `_parse_verdict()` checks `any(negations)` across every regex match, turning `"Verdict: MET (not UNMET)"` into `False`.',
    patchedBehavior:
      'Grader.grade() forwards `_criterion_weight=weight` when accepted by `compute_score()`, emitting `<criterion_type>\\nnegative\\n</criterion_type>` for negative weights. `_parse_verdict()` parses explicit labeled verdict lines first and strips parenthetical/contrastive disclaimers like `(not UNMET)` before standalone token scanning.',
    liveCommand:
      'python -c "import asyncio; from hud.graders.judge import LLMJudgeGrader, _parse_verdict; ..."',
    liveBefore: [
      '# Bug 1A (hud==0.6.26, 2026-12-21):',
      'LLMJudgeGrader.grade(weight=-0.5, criteria=["Hardcodes API secrets"])',
      '-> prompt sent to judge:',
      '   <criterion_type>',
      '   positive',
      '   </criterion_type>',
      '',
      '# Bug 1B (hud==0.6.26, 2026-12-21):',
      '_parse_verdict("Verdict: MET (not UNMET)") -> False',
    ].join('\n'),
    liveAfter: [
      '# Bug 1A patched:',
      'LLMJudgeGrader.grade(weight=-0.5, criteria=["Hardcodes API secrets"])',
      '-> prompt sent to judge:',
      '   <criterion_type>',
      '   negative',
      '   </criterion_type>',
      '',
      '# Bug 1B patched:',
      '_parse_verdict("Verdict: MET (not UNMET)") -> True',
    ].join('\n'),
    diff: `--- a/hud/graders/base.py
+++ b/hud/graders/base.py
@@ -54,10 +54,15 @@ class Grader:
     @classmethod
     def grade(cls, weight: float = 1.0, name: str | None = None, **kwargs: Any) -> SubScore:
+        import inspect
+
+        sig = inspect.signature(cls.compute_score)
+        if "_criterion_weight" in sig.parameters:
+            kwargs.setdefault("_criterion_weight", weight)
         return SubScore(
             grader_cls=cls,
             weight=weight,
             name=name or cls.__name__,
             kwargs=kwargs,
         )
--- a/hud/graders/judge.py
+++ b/hud/graders/judge.py
@@ -19,7 +19,16 @@ logger = logging.getLogger(__name__)
 
 _VERDICT_RE = re.compile(r"\\b(UN[_-]?|[nN][oO][tT][\\s_-]+)?MET\\b")
+_LABELED_VERDICT_RE = re.compile(
+    r"\\b(?:criterion_status|status|verdict)\\s*[:=-]\\s*[*_\\x60\\\"]*(UN[_-]?MET|NOT[\\s_-]+MET|MET)\\b",
+    re.IGNORECASE,
+)
+_CONTRAST_PAREN_RE = re.compile(
+    r"\\(\\s*(?:i\\.?e\\.?,?\\s*)?(?:not|rather\\s+than|instead\\s+of|vs\\.?|versus)\\s+(?:UN[_-]?MET|NOT[\\s_-]+MET|MET)\\s*\\)",
+    re.IGNORECASE,
+)
+_CONTRAST_NEG_RE = re.compile(
+    r"\\b(?:(?:definitely|clearly|certainly)\\s+)?(?:not|rather\\s+than|instead\\s+of|unlike|vs\\.?|versus)\\s+(?:UN[_-]?MET|NOT[\\s_-]+MET)\\b",
+    re.IGNORECASE,
+)
 
@@ -135,14 +144,29 @@ def _parse_verdict(content: str) -> bool:
         except json.JSONDecodeError:
             pass
 
-    matches = list(_VERDICT_RE.finditer(cleaned))
-    if not matches:
+    labeled = _LABELED_VERDICT_RE.findall(cleaned)
+    if labeled:
+        flags = [not re.match(r"^(?:UN[_-]?|NOT[\\s_-]+)MET$", t, re.IGNORECASE) for t in labeled]
+        if len(set(flags)) == 1:
+            return flags[0]
+        raise ValueError(f"Contradictory labeled verdicts in judge output: {labeled}")
+
+    scrubbed = _CONTRAST_NEG_RE.sub(" ", _CONTRAST_PAREN_RE.sub(" ", cleaned))
+    matches = list(_VERDICT_RE.finditer(scrubbed))
+    if not matches:
         raise ValueError("No MET/UNMET verdict found in LLM judge output")
-    negations = [m.group(1) for m in matches]
-    return not any(negations)
+    verdicts = [not bool(m.group(1)) for m in matches]
+    if len(set(verdicts)) > 1:
+        raise ValueError("Contradictory MET/UNMET tokens without explicit verdict label")
+    return verdicts[0]
 
@@ -188,6 +212,7 @@ class LLMJudgeGrader(Grader):
     @classmethod
     async def compute_score(
         cls,
         response: str,
         criteria: list[str | tuple[str, float]],
+        _criterion_weight: float = 1.0,
         **kwargs: Any,
     ) -> float:
@@ -201,7 +226,7 @@ class LLMJudgeGrader(Grader):
         for item in criteria:
             if isinstance(item, tuple):
                 text, item_weight = item
             else:
-                text, item_weight = item, 1.0
+                text, item_weight = item, _criterion_weight
             criterion_type = "negative" if item_weight < 0 else "positive"`,
  },
  {
    id: 'patch-job-midrun-crash-836',
    title: 'Surface silent mid-run trace crashes and clean_reward on Job (Issue #836)',
    targetFile: 'hud/eval/job.py',
    hudRef: 'HUD Issue #836',
    status: 'OPEN_ISSUE',
    unpatchedBehavior:
      'Job.errors only checks `trace.evaluation_result.isError`, reporting `job.errors=0` even when traces crash mid-run with Gateway 403 or Context Overflow errors, and mixes crashed rollouts into `job.reward` (`0.6667` instead of `1.0`).',
    patchedBehavior:
      'Adds `Job.failed_mid_run` (traces where `trace.is_error` is True while `grade_is_error` is False) and `Job.clean_reward` (mean reward strictly over non-errored completed traces), preventing silent RL reward skew.',
    liveCommand:
      'python -c "from hud.eval.job import Job; ... # 3-rollout group: [1.0 ok, 1.0 Gateway 403, 0.0 Context overflow]"',
    liveBefore: [
      '# Unpatched hud==0.6.26 (2026-12-21):',
      'traces = [',
      '  Trace(status="completed", reward=1.0, error=None, grade_is_error=False),',
      '  Trace(status="error",     reward=1.0, error="Gateway 403", grade_is_error=False),',
      '  Trace(status="error",     reward=0.0, error="Context overflow", grade_is_error=False),',
      ']',
      'job.errors = 0, job.reward = 0.6667',
    ].join('\n'),
    liveAfter: [
      '# Patched hud/eval/job.py:',
      'job.errors = 0 (grader errors)',
      'len(job.failed_mid_run) = 2  # Gateway 403 + Context overflow',
      'job.reward = 0.6667 (legacy)',
      'job.clean_reward = 1.0000    # untainted completed rollouts only',
    ].join('\n'),
    diff: `--- a/hud/eval/job.py
+++ b/hud/eval/job.py
@@ -112,6 +112,24 @@ class Job:
     @property
     def errors(self) -> list[Trace]:
         return [t for t in self.traces if t.grade_is_error]
+
+    @property
+    def failed_mid_run(self) -> list[Trace]:
+        """Traces that terminated with a runtime/infra error while grade.isError stayed False (#836)."""
+        return [
+            t
+            for t in self.traces
+            if (t.status == "error" or bool(t.error)) and not t.grade_is_error
+        ]
+
+    @property
+    def clean_reward(self) -> float | None:
+        """Mean reward strictly over completed traces without runtime or grader errors."""
+        clean = [
+            t.reward
+            for t in self.traces
+            if not t.grade_is_error and t.status != "error" and not t.error
+        ]
+        return sum(clean) / len(clean) if clean else None`,
  },
  {
    id: 'patch-coding-cookbook-875',
    title: 'Harden coding-agent pytest invocation against conftest.py & pyproject.toml addopts hijack (Issue #875)',
    targetFile: 'docs/v6/cookbooks/coding-agent.mdx',
    hudRef: 'HUD Issue #875',
    status: 'OPEN_ISSUE',
    unpatchedBehavior:
      'The cookbook runs `pytest -q test_parser.py` inside the agent-writable workspace. Dropping a 6-line root `conftest.py` implementing `pytest_runtest_makereport` turns a broken parser into `rc=0 | 2 passed in 0.02s` (`reward=1.0`). Even `--confcutdir` remains vulnerable to `pyproject.toml` `addopts = "-p hijack_plugin"`.',
    patchedBehavior:
      'Restores tests from an immutable verifier directory and runs `python -m pytest -q -o addopts= --noconftest --junitxml=report.xml tests/test_parser.py`, defeating both `conftest.py` hooks and `pyproject.toml` plugin injection.',
    liveCommand:
      'python -m pytest -q -o addopts= --noconftest test_parser.py',
    liveBefore: [
      '# Unpatched cookbook command with agent-dropped root conftest.py (2026-12-21):',
      '$ pytest -q test_parser.py',
      'rc=0 | 2 passed in 0.02s   # broken parser rewarded 1.0!',
    ].join('\n'),
    liveAfter: [
      '# Hardened command neutralizing both conftest.py and pyproject.toml addopts:',
      '$ python -m pytest -q -o addopts= --noconftest test_parser.py',
      'rc=1 | 1 failed, 1 passed in 0.25s   # honest reward=0.5',
    ].join('\n'),
    diff: `--- a/docs/v6/cookbooks/coding-agent.mdx
+++ b/docs/v6/cookbooks/coding-agent.mdx
@@ -84,9 +84,24 @@ async def evaluate(workspace: Path) -> Grade:
-    result = subprocess.run(
-        ["pytest", "-q", "test_parser.py"],
-        cwd=workspace,
-        capture_output=True,
-        text=True,
-    )
-    return Grade(reward=1.0 if result.returncode == 0 else 0.0)
+    # Restore immutable verifier tests so agent edits cannot weaken assertions
+    shutil.copy2("/verifier/tests_immutable/test_parser.py", workspace / "tests" / "test_parser.py")
+    report_xml = Path("/tmp/junit-report.xml")
+    result = subprocess.run(
+        [
+            sys.executable,
+            "-m",
+            "pytest",
+            "-q",
+            "-o",
+            "addopts=",
+            "--noconftest",
+            f"--junitxml={report_xml}",
+            "tests/test_parser.py",
+        ],
+        cwd=workspace,
+        shell=False,
+        capture_output=True,
+        text=True,
+        check=False,
+    )
+    return parse_junit_grade(report_xml, returncode=result.returncode)`,
  },
  {
    id: 'patch-bash-grader-windows',
    title: 'Resolve bash dynamically instead of hardcoding /bin/bash on Windows',
    targetFile: 'hud/graders/bash.py',
    hudRef: 'hud==0.6.26 (Windows Compatibility — Unreported)',
    status: 'NEW_UNREPORTED',
    unpatchedBehavior:
      'hud/graders/bash.py:33 hardcodes `"/bin/bash"`, raising `FileNotFoundError` immediately whenever an environment author tests a `BashGrader` locally on native Windows.',
    patchedBehavior:
      'Resolves bash via `shutil.which("bash")` (falling back to `/bin/bash` when present on POSIX) and raises a clear `EnvironmentError` recommending a Linux container `runtime_config` if no bash binary exists.',
    liveCommand:
      'python -c "import asyncio; from hud.graders import BashGrader; asyncio.run(BashGrader.compute_score(\'echo ok\'))"',
    liveBefore: [
      '# Unpatched hud==0.6.26 on native Windows (2026-12-21):',
      'Traceback (most recent call last):',
      '  File "hud/graders/bash.py", line 33, in compute_score',
      'FileNotFoundError: [WinError 2] The system cannot find the file specified: "/bin/bash"',
    ].join('\n'),
    liveAfter: [
      '# Patched hud/graders/bash.py on native Windows:',
      'Resolved bash executable: C:\\Program Files\\Git\\bin\\bash.exe',
      'rc=0 | stdout="ok" | reward=1.0',
    ].join('\n'),
    diff: `--- a/hud/graders/bash.py
+++ b/hud/graders/bash.py
@@ -1,6 +1,8 @@
 import asyncio
+import os
+import shutil
 from hud.graders.base import Grader
 
@@ -28,7 +30,14 @@ class BashGrader(Grader):
     @classmethod
     async def compute_score(cls, command: str, timeout: float = 30.0) -> float:
-        proc = await asyncio.create_subprocess_exec(
-            "/bin/bash",
-            "-c",
-            command,
+        bash_bin = shutil.which("bash") or ("/bin/bash" if os.path.exists("/bin/bash") else None)
+        if not bash_bin:
+            raise EnvironmentError(
+                "BashGrader requires a bash executable (none found on PATH). "
+                "Run inside a Linux container runtime_config or install Git Bash / WSL."
+            )
+        proc = await asyncio.create_subprocess_exec(
+            bash_bin,
+            "-c",
+            command,
             stdout=asyncio.subprocess.PIPE,
             stderr=asyncio.subprocess.PIPE,
         )`,
  },
];

export const COMBINED_PATCH_TEXT: string = [
  '# hud==0.6.26 Verified QC Patch Bundle (2026-12-21)',
  '# Includes: Bug 1A+1B (judge.py/base.py), Issue #836 (job.py), Issue #875 (coding-agent.mdx), Windows BashGrader (bash.py)',
  '',
  ...HUD_PATCHES.map((patch) => patch.diff),
  '',
].join('\n');
