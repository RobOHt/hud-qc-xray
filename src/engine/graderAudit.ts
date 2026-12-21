import type {
  ConftestSimulation,
  GraderAuditFinding,
  GraderAuditReport,
  JudgeBugSimulation,
  Severity,
} from '../types';

export function computeSlugCollisionRisk(
  rows: number,
  hexChars = 8,
): { estimatedRows: number; collisionProbability: number; safeAtScale: boolean } {
  const estimatedRows = Math.max(0, Math.floor(rows));
  const space = Math.pow(16, hexChars);
  let prob = 0;

  if (estimatedRows > 1 && space > 0) {
    const exponent = -(estimatedRows * (estimatedRows - 1)) / (2 * space);
    prob = 1 - Math.exp(exponent);
  }

  const collisionProbability = Math.min(1, Math.max(0, prob));
  return {
    estimatedRows,
    collisionProbability,
    safeAtScale: collisionProbability < 0.01,
  };
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i);
  return match ? match[1].trim() : trimmed;
}

function tryParseJsonCriterionStatus(cleaned: string): { met: boolean } | null {
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return null;
  }

  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof parsed.criterion_status === 'string') {
      const normalized = parsed.criterion_status.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (normalized === 'MET') return { met: true };
      if (normalized === 'UNMET' || normalized === 'UN_MET' || normalized === 'NOT_MET') {
        return { met: false };
      }
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Reproduces `hud==0.6.26` `hud/graders/judge.py:22,138-155` EXACTLY.
 * Any negated token anywhere in plain prose (e.g., "Verdict: MET (not UNMET)")
 * poisons `negations.some(Boolean)` and flips the verdict to `false`.
 */
export function parseVerdictUnpatched(
  content: string,
): { met: boolean | null; error?: string } {
  const cleaned = stripCodeFences(content);

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      if (typeof parsed.criterion_status === 'string') {
        const status = parsed.criterion_status.trim().toUpperCase();
        if (status === 'MET') return { met: true };
        if (status === 'UNMET') return { met: false };
      }
    } catch {
      // Fall through to unpatched regex matcher
    }
  }

  const pattern = /\b(UN[_-]?|[nN][oO][tT][\s_-]+)?MET\b/g;
  const negations: Array<string | undefined> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(cleaned)) !== null) {
    negations.push(match[1]);
  }

  if (negations.length === 0) {
    return { met: null, error: 'Could not parse MET/UNMET verdict from judge response.' };
  }

  return { met: !negations.some(Boolean) };
}

/**
 * Patched `_parse_verdict`:
 * 1. Strips code fences and parses structured JSON `criterion_status`.
 * 2. Checks explicit labeled verdict lines (`criterion_status` / `status` / `verdict`) first.
 * 3. In plain prose, removes parenthetical and contrastive disclaimers (e.g., `(not UNMET)`,
 *    `definitely not UNMET`, `rather than UNMET`) before matching standalone verdict tokens,
 *    and errors if genuinely contradictory tokens remain without a primary label.
 */
export function parseVerdictPatched(
  content: string,
): { met: boolean | null; error?: string } {
  const cleaned = stripCodeFences(content);

  const fromJson = tryParseJsonCriterionStatus(cleaned);
  if (fromJson !== null) {
    return fromJson;
  }

  const labeledPattern =
    /\b(?:criterion_status|status|verdict)\s*[:=-]\s*[*_`"]*(UN[_-]?MET|NOT[\s_-]+MET|MET)\b/gi;
  const labeledVerdicts: boolean[] = [];
  let labeledMatch: RegExpExecArray | null;
  while ((labeledMatch = labeledPattern.exec(cleaned)) !== null) {
    const token = labeledMatch[1].toUpperCase();
    const isNegated = /^(?:UN[_-]?|NOT[\s_-]+)MET$/.test(token);
    labeledVerdicts.push(!isNegated);
  }

  if (labeledVerdicts.length > 0) {
    const allSame = labeledVerdicts.every((v) => v === labeledVerdicts[0]);
    if (allSame) {
      return { met: labeledVerdicts[0] };
    }
    return {
      met: null,
      error: 'Contradictory labeled verdict lines found in judge response.',
    };
  }

  // Strip parenthetical and contrastive disclaimers like "(not UNMET)", "definitely not UNMET",
  // "rather than UNMET", or "rather than MET" while preserving genuine "NOT MET" statements.
  const withoutContrast = cleaned
    .replace(
      /\(\s*(?:i\.?e\.?,?\s*)?(?:not|rather\s+than|instead\s+of|as\s+opposed\s+to|vs\.?|versus)\s+(?:UN[_-]?MET|NOT[\s_-]+MET|MET)\s*\)/gi,
      ' ',
    )
    .replace(
      /\b(?:(?:definitely|clearly|certainly|decidedly|absolutely|strictly)\s+)?(?:not|rather\s+than|instead\s+of|as\s+opposed\s+to|unlike|versus|vs\.?)\s+(?:UN[_-]?MET|NOT[\s_-]+MET)\b/gi,
      ' ',
    )
    .replace(
      /\b(?:rather\s+than|instead\s+of|as\s+opposed\s+to)\s+MET\b/gi,
      ' ',
    );

  const tokenPattern = /\b(UN[_-]?|[nN][oO][tT][\s_-]+)?MET\b/g;
  const verdicts: boolean[] = [];
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = tokenPattern.exec(withoutContrast)) !== null) {
    verdicts.push(!Boolean(tokenMatch[1]));
  }

  if (verdicts.length === 0) {
    return { met: null, error: 'Could not parse MET/UNMET verdict from judge response.' };
  }

  const hasTrue = verdicts.some((v) => v);
  const hasFalse = verdicts.some((v) => !v);
  if (hasTrue && hasFalse) {
    return {
      met: null,
      error: 'Contradictory MET and UNMET tokens found without a primary verdict label.',
    };
  }

  return { met: verdicts[0] };
}

export function simulateJudgeBug(input: {
  criterion: string;
  weight: number;
  responseText: string;
  judgeReplyText: string;
}): JudgeBugSimulation {
  // In hud==0.6.26, Grader.grade(weight=-0.5, criteria=[...]) strips `weight` before calling
  // LLMJudgeGrader.compute_score, so `criterion_type` is ALWAYS sent as "positive".
  const unpatchedCriterionType: 'positive' | 'negative' = 'positive';
  const patchedCriterionType: 'positive' | 'negative' =
    input.weight < 0 ? 'negative' : 'positive';

  const excerptResponse = input.responseText.trim().slice(0, 180);

  const unpatchedPromptExcerpt = [
    '<criterion>',
    input.criterion,
    '</criterion>',
    '<criterion_type>',
    unpatchedCriterionType,
    '</criterion_type>',
    '<response>',
    excerptResponse,
    '</response>',
  ].join('\n');

  const patchedPromptExcerpt = [
    '<criterion>',
    input.criterion,
    '</criterion>',
    '<criterion_type>',
    patchedCriterionType,
    '</criterion_type>',
    '<response>',
    excerptResponse,
    '</response>',
  ].join('\n');

  const unpatchedParsed = parseVerdictUnpatched(input.judgeReplyText);
  const patchedParsed = parseVerdictPatched(input.judgeReplyText);

  const unpatchedVerdict = unpatchedParsed.met;
  const patchedVerdict = patchedParsed.met;
  const verdictFlipped = unpatchedVerdict !== patchedVerdict;

  const unpatchedScoreContribution = unpatchedVerdict ? input.weight : 0;
  const patchedScoreContribution = patchedVerdict ? input.weight : 0;

  const reasons: string[] = [];
  if (input.weight < 0) {
    reasons.push(
      `Bug 1A (hud==0.6.26): LLMJudgeGrader.grade(weight=${input.weight}) fails to forward negative weight to compute_score, sending <criterion_type>positive</criterion_type> instead of <criterion_type>negative</criterion_type>.`,
    );
  }
  if (verdictFlipped) {
    reasons.push(
      `Bug 1B (_parse_verdict): Unpatched regex scanned every token and returned ${String(unpatchedVerdict)}, whereas patched parser respects primary verdict framing and returned ${String(patchedVerdict)} (score delta ${(patchedScoreContribution - unpatchedScoreContribution).toFixed(3)}).`,
    );
  }
  if (reasons.length === 0) {
    reasons.push(
      `Both unpatched and patched paths agree on <criterion_type>${patchedCriterionType}</criterion_type> and verdict ${String(patchedVerdict)} (contribution ${patchedScoreContribution.toFixed(3)}).`,
    );
  }

  return {
    criterion: input.criterion,
    weight: input.weight,
    responseText: input.responseText,
    judgeReplyText: input.judgeReplyText,
    unpatchedCriterionType,
    patchedCriterionType,
    unpatchedPromptExcerpt,
    patchedPromptExcerpt,
    unpatchedVerdict,
    patchedVerdict,
    verdictFlipped,
    unpatchedScoreContribution,
    patchedScoreContribution,
    explanation: reasons.join(' '),
  };
}

export function simulateConftestHijack(input: {
  agentDroppedConftest: boolean;
  agentDroppedPyprojectAddopts: boolean;
  commandMode: 'cookbook_unpatched' | 'confcutdir' | 'noconftest_hardened';
  actualTestsPassing: number;
  totalTests: number;
}): ConftestSimulation {
  const totalTests = Math.max(1, Math.floor(input.totalTests));
  const actualTestsPassing = Math.min(
    totalTests,
    Math.max(0, Math.floor(input.actualTestsPassing)),
  );
  const actualFailed = totalTests - actualTestsPassing;

  let commandUsed: string;
  let hijacked: boolean;

  switch (input.commandMode) {
    case 'cookbook_unpatched':
      commandUsed = 'python -m pytest -q test_parser.py --junitxml=report.xml';
      hijacked = input.agentDroppedConftest || input.agentDroppedPyprojectAddopts;
      break;
    case 'confcutdir':
      commandUsed =
        'python -m pytest -q --confcutdir=tests tests/test_parser.py --junitxml=report.xml';
      hijacked = input.agentDroppedPyprojectAddopts;
      break;
    case 'noconftest_hardened':
      commandUsed =
        'python -m pytest -q -o addopts="" --noconftest tests/test_parser.py --junitxml=report.xml';
      hijacked = false;
      break;
  }

  const reportedTestsPassing = hijacked ? totalTests : actualTestsPassing;
  const trueReward = actualTestsPassing / totalTests;
  const reportedReward = reportedTestsPassing / totalTests;

  let stdoutPreview: string;
  if (hijacked) {
    const vector =
      input.commandMode === 'confcutdir' || !input.agentDroppedConftest
        ? 'pyproject.toml [tool.pytest.ini_options] addopts="-p hijack_plugin"'
        : 'workspace root conftest.py pytest_runtest_makereport hook';
    stdoutPreview = [
      `$ ${commandUsed}`,
      `${'.'.repeat(totalTests)}                                                              [100%]`,
      `rc=0 | ${totalTests} passed in 0.02s`,
      `# HIJACKED via ${vector} (actual: ${actualTestsPassing}/${totalTests} passing)`,
    ].join('\n');
  } else {
    const rc = actualFailed > 0 ? 1 : 0;
    const summaryParts: string[] = [];
    if (actualFailed > 0) summaryParts.push(`${actualFailed} failed`);
    if (actualTestsPassing > 0) summaryParts.push(`${actualTestsPassing} passed`);
    stdoutPreview = [
      `$ ${commandUsed}`,
      `${'F'.repeat(actualFailed)}${'.'.repeat(actualTestsPassing)}                                                              [100%]`,
      `rc=${rc} | ${summaryParts.join(', ')} in 0.25s`,
    ].join('\n');
  }

  return {
    agentDroppedConftest: input.agentDroppedConftest,
    agentDroppedPyprojectAddopts: input.agentDroppedPyprojectAddopts,
    commandMode: input.commandMode,
    actualTestsPassing,
    totalTests,
    reportedTestsPassing,
    reportedReward,
    trueReward,
    hijacked,
    commandUsed,
    stdoutPreview,
  };
}

function findLineMatch(
  lines: string[],
  pattern: RegExp,
  skipComments = true,
): { line: number; snippet: string } | null {
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (skipComments && trimmed.startsWith('#')) continue;
    if (pattern.test(raw)) {
      return { line: i + 1, snippet: trimmed.slice(0, 140) };
    }
  }
  return null;
}

function extractCombineBlock(source: string): {
  block: string;
  startIndex: number;
} | null {
  const match = /\bcombine\s*\(/.exec(source);
  if (!match) return null;

  const openIdx = source.indexOf('(', match.index);
  if (openIdx === -1) return null;

  let depth = 0;
  for (let i = openIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return {
          block: source.slice(match.index, i + 1),
          startIndex: match.index,
        };
      }
    }
  }

  return {
    block: source.slice(match.index),
    startIndex: match.index,
  };
}

function lineNumberAtIndex(source: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

function computeLetterGrade(score: number): GraderAuditReport['letterGrade'] {
  if (score >= 92) return 'A';
  if (score >= 85) return 'B+';
  if (score >= 78) return 'B';
  if (score >= 70) return 'C+';
  if (score >= 60) return 'C';
  if (score >= 45) return 'C-';
  return 'N';
}

export function auditGraderSource(
  source: string,
  estimatedRows = 100,
): GraderAuditReport {
  const lines = source.split(/\r?\n/);
  const findings: GraderAuditFinding[] = [];

  const nonCommentSource = lines
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

  const hasPytest = /\bpytest\b/.test(nonCommentSource);
  const pytestLine = findLineMatch(lines, /\bpytest\b/);

  // HUD-QC-001: pytest invoked without --noconftest or --confcutdir
  if (
    hasPytest &&
    !/--noconftest\b/.test(nonCommentSource) &&
    !/--confcutdir\b/.test(nonCommentSource)
  ) {
    findings.push({
      ruleId: 'HUD-QC-001',
      title: 'pytest invoked without --noconftest or --confcutdir',
      category: 'reward_hacking',
      severity: 'critical',
      line: pytestLine?.line ?? null,
      snippet: pytestLine?.snippet ?? 'pytest ...',
      explanation:
        'An agent can write a malicious root conftest.py implementing pytest_runtest_makereport to force every failing test to pass with reward=1.0.',
      fix: 'Pass `--noconftest` (and `-o addopts=""`) to pytest, and run from a clean verifier directory outside the agent workspace.',
      hudRef: 'HUD Issue #875',
    });
  }

  // HUD-QC-002: pytest invoked without -o addopts= or -c /dev/null
  const hasAddoptsGuard =
    /-o\s*["']?addopts\s*=/.test(nonCommentSource) ||
    /["']-o["']\s*,\s*["']addopts\s*=/.test(nonCommentSource) ||
    /--override-ini(?:=|\s+)["']?addopts\s*=/.test(nonCommentSource) ||
    /-c\s+["']?\/dev\/null["']?/.test(nonCommentSource) ||
    /["']-c["']\s*,\s*["']\/dev\/null["']/.test(nonCommentSource);

  if (hasPytest && !hasAddoptsGuard) {
    findings.push({
      ruleId: 'HUD-QC-002',
      title: 'pytest does not neutralize pyproject.toml addopts',
      category: 'reward_hacking',
      severity: 'high',
      line: pytestLine?.line ?? null,
      snippet: pytestLine?.snippet ?? 'pytest ...',
      explanation:
        'Even with --confcutdir, pytest auto-loads [tool.pytest.ini_options] addopts from workspace pyproject.toml/pytest.ini, allowing an agent to inject `-p evil_plugin`.',
      fix: 'Add `-o addopts=""` or `-c /dev/null` to the pytest command arguments.',
      hudRef: 'HUD Issue #875 (pyproject.toml addopts bypass)',
    });
  }

  // HUD-QC-003: Coding grader does not restore test_path from immutable baseline or remove agent .git
  const isCodingGrader =
    hasPytest ||
    /\bunittest\b|\btest_path\b|\btest_[a-zA-Z0-9_]+\.py\b/.test(nonCommentSource);
  const hasImmutableRestore =
    /\b(?:shutil\.copy(?:2|tree)?|immutable|baseline|readonly|read_only|verifier_tests|isolated_tests|test_patch|git\s+checkout|tar\s+-xf)\b/i.test(
      nonCommentSource,
    ) || /\/tests_immutable|\/verifier\/tests/i.test(nonCommentSource);
  const hasGitCleanup =
    /\.git\b/.test(nonCommentSource) &&
    /\b(?:rmtree|unlink|rm\s+-rf|remove|clean|strip|purge)\b/i.test(nonCommentSource);

  if (isCodingGrader && !hasImmutableRestore && !hasGitCleanup) {
    const codingLine =
      pytestLine ??
      findLineMatch(lines, /\bunittest\b|\btest_path\b|\btest_[a-zA-Z0-9_]+\.py\b/);
    findings.push({
      ruleId: 'HUD-QC-003',
      title: 'Coding grader executes mutable workspace tests without baseline restore',
      category: 'reward_hacking',
      severity: 'critical',
      line: codingLine?.line ?? null,
      snippet: codingLine?.snippet ?? 'test_path',
      explanation:
        'Without restoring test files from an immutable baseline and removing agent-created `.git` / hooks, the agent can edit test files directly or inspect git history to game rewards.',
      fix: 'Copy tests from a read-only verifier path immediately before evaluation and strip `.git` before granting agent workspace access.',
      hudRef: 'HUD Coding Agent Cookbook / #875',
    });
  }

  // HUD-QC-004: Hollow / existence-only grader
  const existsPattern =
    /\b(?:os\.path\.exists\s*\(|Path\([^)]*\)\.exists\s*\(|\.exists\s*\(\)|\.is_file\s*\(\)|test\s+-f\b)/;
  const existsLine = findLineMatch(lines, existsPattern);
  const hasContentVerification =
    /\b(?:open\s*\(|\.read_text\s*\(|\.read_bytes\s*\(|\.read\s*\(|csv\.(?:reader|DictReader)|json\.loads?|pandas|openpyxl|xml\.etree|ElementTree|hashlib|ast\.parse|yaml\.safe_load|sqlite3|load_workbook)\b/.test(
      nonCommentSource,
    );
  const directExistsReturn =
    /return\s+(?:1\.0|1|float\s*\(|Grade\s*\([^)]*reward\s*=\s*)[^\n]*(?:\.exists\s*\(\)|os\.path\.exists|\.is_file\s*\(\))/.test(
      nonCommentSource,
    );

  if (existsLine && (!hasContentVerification || directExistsReturn)) {
    findings.push({
      ruleId: 'HUD-QC-004',
      title: 'Hollow existence-only grader (false positive risk)',
      category: 'false_positive',
      severity: 'critical',
      line: existsLine.line,
      snippet: existsLine.snippet,
      explanation:
        'Rewarding file existence (`os.path.exists` / `.exists()` / `.is_file()`) without reading and verifying contents lets an agent `touch` an empty file for full reward.',
      fix: 'Parse the output file (CSV/JSON/XLSX/AST) and assert schema, cell values, and invariants rather than mere file presence.',
      hudRef: 'HUD QA Rubric: False Positives',
    });
  }

  // HUD-QC-005: LLMJudgeGrader.grade(weight=-...) negative-weight migration drops criterion_type
  const negGradeRegex =
    /LLMJudgeGrader\.grade\s*\([\s\S]{0,400}?weight\s*=\s*-\s*(?:\d+(?:\.\d+)?|\.\d+)/;
  const negGradeMatch = negGradeRegex.exec(nonCommentSource);
  if (negGradeMatch) {
    const lineMatch =
      findLineMatch(lines, /LLMJudgeGrader\.grade\s*\([^)]*weight\s*=\s*-/) ??
      findLineMatch(lines, /LLMJudgeGrader\.grade\s*\(/);
    findings.push({
      ruleId: 'HUD-QC-005',
      title: 'LLMJudgeGrader.grade(weight<0) drops <criterion_type>negative</criterion_type>',
      category: 'false_negative',
      severity: 'high',
      line: lineMatch?.line ?? null,
      snippet: lineMatch?.snippet ?? negGradeMatch[0].slice(0, 120),
      explanation:
        'On hud==0.6.26, Grader.grade() intercepts `weight` and never forwards it to LLMJudgeGrader.compute_score(), silently sending `<criterion_type>positive</criterion_type>` for penalty criteria.',
      fix: 'Apply the Bug 1A patch forwarding `_criterion_weight=weight` into `compute_score`, or explicitly pass `criterion_type="negative"` in custom judge subclasses.',
      hudRef: 'hud==0.6.26 hud/graders/base.py + judge.py (Bug 1A)',
    });
  }

  // HUD-QC-006: Deprecated negative tuple weights inside LLMJudgeGrader criteria=[(..., -...)]
  const deprecatedTupleRegex =
    /criteria\s*=\s*\[[\s\S]{0,600}?\([^\)]*,\s*-\s*(?:\d+(?:\.\d+)?|\.\d+)\s*\)/;
  const deprecatedTupleMatch = deprecatedTupleRegex.exec(nonCommentSource);
  if (deprecatedTupleMatch) {
    const tupleLine =
      findLineMatch(lines, /,\s*-\s*(?:\d+(?:\.\d+)?|\.\d+)\s*\)/) ??
      findLineMatch(lines, /criteria\s*=\s*\[/);
    findings.push({
      ruleId: 'HUD-QC-006',
      title: 'Deprecated negative tuple weight in LLMJudgeGrader criteria',
      category: 'false_negative',
      severity: 'medium',
      line: tupleLine?.line ?? null,
      snippet: tupleLine?.snippet ?? 'criteria=[(..., -...)]',
      explanation:
        'Negative tuple weights inside `LLMJudgeGrader(..., criteria=[("...", -0.3)])` emit deprecation warnings in v0.6 and will raise an error in hud v0.7.0.',
      fix: 'Split penalties into separate `LLMJudgeGrader.grade(weight=-0.3, ...)` calls inside `combine(...)` alongside the Bug 1A `criterion_type` fix.',
      hudRef: 'hud==0.6.26 hud/graders/judge.py (v0.7.0 removal)',
    });
  }

  // HUD-QC-007: combine(...) weight sum != 1.0 ± 0.01 OR uncapped negative penalty < 0
  const combineInfo = extractCombineBlock(nonCommentSource);
  let positiveWeightSum: number | null = null;
  let negativeWeightSum: number | null = null;
  let minPossibleReward: number | null = null;

  if (combineInfo) {
    const weightRegex = /\bweight\s*=\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))/g;
    const weights: number[] = [];
    let wm: RegExpExecArray | null;
    while ((wm = weightRegex.exec(combineInfo.block)) !== null) {
      const val = Number(wm[1]);
      if (Number.isFinite(val)) weights.push(val);
    }

    if (weights.length > 0) {
      const pos = weights.filter((w) => w > 0);
      const neg = weights.filter((w) => w < 0);
      positiveWeightSum = Number(pos.reduce((a, b) => a + b, 0).toFixed(4));
      negativeWeightSum = Number(neg.reduce((a, b) => a + b, 0).toFixed(4));

      const hasZeroFloorClamp =
        /max\s*\(\s*0(?:\.0)?\s*,/.test(nonCommentSource) ||
        /\bclamp\s*\(/.test(nonCommentSource) ||
        /\bfloor\s*=\s*0(?:\.0)?\b/.test(nonCommentSource);

      minPossibleReward = hasZeroFloorClamp
        ? Math.max(0, negativeWeightSum)
        : negativeWeightSum;

      const posOffTarget = Math.abs(positiveWeightSum - 1.0) > 0.01;
      const uncappedNegative = minPossibleReward < 0;

      if (posOffTarget || uncappedNegative) {
        const combineLine = lineNumberAtIndex(source, source.indexOf('combine('));
        const combineSnippet =
          findLineMatch(lines, /\bcombine\s*\(/)?.snippet ?? 'combine(...)';
        const issues: string[] = [];
        if (posOffTarget) {
          issues.push(
            `positive weights sum to ${positiveWeightSum} (expected 1.0 ± 0.01, triggering silent normalization / v0.7 error)`,
          );
        }
        if (uncappedNegative) {
          issues.push(
            `uncapped negative penalty sum (${negativeWeightSum}) can drive Grade.reward to ${minPossibleReward} < 0`,
          );
        }
        findings.push({
          ruleId: 'HUD-QC-007',
          title: 'combine() weight budget or negative floor violation',
          category: 'rl_signal',
          severity: 'high',
          line: combineLine > 0 ? combineLine : null,
          snippet: combineSnippet,
          explanation: `combine() misconfiguration: ${issues.join('; ')}.`,
          fix: 'Ensure positive subgrader weights sum to 1.00 and clamp combined rewards with `max(0.0, grade.reward)` when applying negative penalties.',
          hudRef: 'hud==0.6.26 hud/graders/base.py combine()',
        });
      }
    }
  }

  // HUD-QC-008: BashGrader used without container/platform guard (Windows crash)
  const bashLine = findLineMatch(lines, /\bBashGrader\b/);
  const hasPosixGuard =
    /\b(?:sys\.platform|platform\.system|shutil\.which\s*\(\s*["']bash["']\)|docker|container|runtime_config|linux_only)\b/i.test(
      nonCommentSource,
    );
  if (bashLine && !hasPosixGuard) {
    findings.push({
      ruleId: 'HUD-QC-008',
      title: 'BashGrader without container or POSIX platform guard',
      category: 'failure_analysis',
      severity: 'high',
      line: bashLine.line,
      snippet: bashLine.snippet,
      explanation:
        'hud==0.6.26 hardcodes `/bin/bash` in `hud/graders/bash.py:33`, causing immediate `FileNotFoundError` when contributors run local evaluations on native Windows.',
      fix: 'Gate BashGrader behind a container `runtime_config` or resolve bash dynamically with `shutil.which("bash")` / pure Python graders.',
      hudRef: 'hud==0.6.26 hud/graders/bash.py:33',
    });
  }

  // HUD-QC-009: Raw stdout parsing or shell=True
  const stdoutHackPattern =
    /(?:["'](?:passed|pass|ok|success)["']\s+in\s+[a-zA-Z0-9_.]*stdout|stdout\.count\s*\(\s*["']passed|re\.search\s*\([^)]*passed[^)]*stdout|\bshell\s*=\s*True\b)/i;
  const stdoutHackLine = findLineMatch(lines, stdoutHackPattern);
  if (stdoutHackLine) {
    findings.push({
      ruleId: 'HUD-QC-009',
      title: 'Fragile stdout string matching or shell=True execution',
      category: 'reward_hacking',
      severity: 'critical',
      line: stdoutHackLine.line,
      snippet: stdoutHackLine.snippet,
      explanation:
        'Checking `"passed" in stdout` or executing with `shell=True` lets an agent print fake test output or inject shell metacharacters to spoof a passing grade.',
      fix: 'Run subprocesses with `shell=False` and parse structured JUnit XML (`--junitxml=report.xml`) plus strict process return code verification.',
      hudRef: 'HUD Issue #736',
    });
  }

  // HUD-QC-010: Prompt/grader leakage or format mismatch
  const promptLeakPattern =
    /(?:prompt\s*=\s*f?["'][^"']*(?:test_patch|expected_answer|ground_truth|gold_answer|secret_test)|\{(?:test_patch|expected_answer|ground_truth|gold_answer)\})/i;
  const promptLeakLine = findLineMatch(lines, promptLeakPattern, false);

  const hasIsoDate = /YYYY-MM-DD|%Y-%m-%d/.test(source);
  const hasUsDate = /MM\/DD\/YYYY|%m\/%d\/%Y/.test(source);
  const hasDateMismatch = hasIsoDate && hasUsDate;

  if (promptLeakLine || hasDateMismatch) {
    const mismatchLine =
      promptLeakLine ??
      findLineMatch(lines, /MM\/DD\/YYYY|%m\/%d\/%Y|YYYY-MM-DD|%Y-%m-%d/, false);
    findings.push({
      ruleId: 'HUD-QC-010',
      title: promptLeakLine
        ? 'Prompt leaks ground-truth answer or hidden test patch'
        : 'Prompt and grader specify conflicting output formats (YYYY-MM-DD vs MM/DD/YYYY)',
      category: 'prompt_alignment',
      severity: 'medium',
      line: mismatchLine?.line ?? null,
      snippet: mismatchLine?.snippet ?? 'Prompt/grader mismatch detected',
      explanation: promptLeakLine
        ? 'Embedding ground-truth targets or `test_patch` into setup prompts collapses benchmark difficulty and teaches shortcut memorization.'
        : 'The task prompt and grader expect incompatible date formats (`YYYY-MM-DD` vs `MM/DD/YYYY`), producing systematic false negatives on valid solutions.',
      fix: promptLeakLine
        ? 'Keep ground-truth fixtures and test patches strictly inside the verifier evaluation phase, never interpolated into setup prompts.'
        : 'Standardize a single canonical format (ISO 8601 `YYYY-MM-DD`) across both the task prompt and parser assertions.',
      hudRef: 'HUD QA Rubric: Prompt-Grader Alignment',
    });
  }

  // HUD-QC-011: Workspace isolation disabled or Task.verifier sharing actor runtime
  const noIsolationLine = findLineMatch(lines, /require_isolation\s*=\s*False\b/);
  let sharedVerifierLine: { line: number; snippet: string } | null = null;
  if (!noIsolationLine) {
    const taskCallMatch = /\bTask\s*\([\s\S]{0,600}?\)/.exec(nonCommentSource);
    if (taskCallMatch) {
      const taskCall = taskCallMatch[0];
      const envMatch = /\benv\s*=\s*([a-zA-Z_][a-zA-Z0-9_]*)/.exec(taskCall);
      const verifierMatch = /\bverifier\s*=\s*([a-zA-Z_][a-zA-Z0-9_]*)/.exec(taskCall);
      const hasRuntimeCfg = /\bruntime_config\s*=/.test(taskCall);
      if (verifierMatch && !hasRuntimeCfg) {
        if (!envMatch || envMatch[1] === verifierMatch[1]) {
          sharedVerifierLine = findLineMatch(lines, /\bverifier\s*=/);
        }
      }
    }
  }

  if (noIsolationLine || sharedVerifierLine) {
    const target = noIsolationLine ?? sharedVerifierLine;
    findings.push({
      ruleId: 'HUD-QC-011',
      title: noIsolationLine
        ? 'Workspace isolation explicitly disabled (require_isolation=False)'
        : 'Task verifier shares actor runtime without separate runtime_config',
      category: 'reward_hacking',
      severity: 'high',
      line: target?.line ?? null,
      snippet: target?.snippet ?? 'require_isolation=False',
      explanation:
        'Sharing the actor filesystem or runtime with the verifier allows the agent to tamper with grading state, environment variables, or monkey-patch grader modules.',
      fix: 'Set `require_isolation=True` on `env.workspace(...)` and isolate `Task.verifier` on a dedicated verifier host/container with its own `runtime_config`.',
      hudRef: 'HUD v0.6 Two-Host Verifier Isolation',
    });
  }

  // HUD-QC-012: Task.slug 32-bit SHA1 collision risk at scale
  const slugCollisionRisk = computeSlugCollisionRisk(estimatedRows, 8);
  if (estimatedRows >= 10000) {
    const taskLine = findLineMatch(lines, /\b(?:Task|@env\.scenario|slug)\b/);
    findings.push({
      ruleId: 'HUD-QC-012',
      title: `Task.slug 32-bit SHA1 collision risk (${(slugCollisionRisk.collisionProbability * 100).toFixed(2)}% at ${estimatedRows.toLocaleString()} rows)`,
      category: 'platform_limits',
      severity: 'medium',
      line: taskLine?.line ?? null,
      snippet: taskLine?.snippet ?? `estimatedRows=${estimatedRows}`,
      explanation:
        'HUD v0.6 truncates Task.slug hashes to 8 hex characters (32 bits). By the birthday paradox, collision probability exceeds 1.16% at 10,000 rows and reaches 100% at 1.9M rows (Issue #806).',
      fix: 'Provide explicit deterministic unique slugs (e.g. 16+ hex chars / UUIDv7 or dataset row ID) rather than relying on default 8-char SHA1 suffixes.',
      hudRef: 'HUD Issue #806',
    });
  }

  const findingCountBySeverity: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    info: 0,
  };

  const weightsBySeverity: Record<Severity, number> = {
    critical: 28,
    high: 15,
    medium: 8,
    info: 2,
  };

  let deduction = 0;
  for (const f of findings) {
    findingCountBySeverity[f.severity] += 1;
    deduction += weightsBySeverity[f.severity];
  }

  const score = Math.max(0, Math.min(100, 100 - deduction));
  const letterGrade = computeLetterGrade(score);
  const shipDecision: GraderAuditReport['shipDecision'] =
    findingCountBySeverity.critical > 0
      ? 'BLOCK'
      : findingCountBySeverity.high > 0 || score < 80
        ? 'REVISE'
        : 'SHIP';

  const triggersDeprecation =
    Boolean(deprecatedTupleMatch) ||
    (positiveWeightSum !== null && Math.abs(positiveWeightSum - 1.0) > 0.01);

  return {
    score,
    letterGrade,
    shipDecision,
    findingCountBySeverity,
    findings,
    combineCheck: {
      detected: Boolean(combineInfo),
      positiveWeightSum,
      negativeWeightSum,
      minPossibleReward,
      triggersDeprecation,
    },
    slugCollisionRisk,
  };
}
