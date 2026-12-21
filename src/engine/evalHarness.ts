import {
  auditGraderSource,
  computeSlugCollisionRisk,
  parseVerdictPatched,
  parseVerdictUnpatched,
  simulateConftestHijack,
  simulateJudgeBug,
} from './graderAudit';
import {
  SHEETBENCH_50_LIVE_ROWS,
  auditLeaderboard,
  simulateUnbalancedBestAtK,
  unbiasedPassAtK,
} from './leaderboardAudit';
import {
  HUD_PLATFORM_LIMITS,
  analyzeJobTraces,
  parseHudTraceJsonl,
} from './traceXray';
import type {
  EvalCaseResult,
  EvalCategory,
  EvalSuiteSummary,
  LeaderboardRow,
  ParsedTraceSummary,
} from '../types';

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function runCase(
  id: string,
  category: EvalCategory,
  name: string,
  hudRef: string,
  fn: () => { passed: boolean; expected: string; actual: string }
): EvalCaseResult {
  const t0 = nowMs();
  try {
    const res = fn();
    return {
      id,
      category,
      name,
      hudRef,
      passed: res.passed,
      expected: res.expected,
      actual: res.actual,
      durationMs: Number((nowMs() - t0).toFixed(3)),
    };
  } catch (err) {
    return {
      id,
      category,
      name,
      hudRef,
      passed: false,
      expected: 'No uncaught exception',
      actual: `Error: ${err instanceof Error ? err.message : String(err)}`,
      durationMs: Number((nowMs() - t0).toFixed(3)),
    };
  }
}

function makeSyntheticTrace(
  overrides: Partial<ParsedTraceSummary> & { traceId: string }
): ParsedTraceSummary {
  return {
    jobId: 'job-eval-1',
    groupId: 'grp-eval-1',
    taskSlug: 'sheet-formula-task',
    model: 'claude-sonnet',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    isError: false,
    gradeIsError: false,
    failedMidRun: false,
    stepCount: 4,
    toolCallCount: 3,
    imageCount: 2,
    fileCount: 1,
    totalBytes: 4096,
    maxStepBytes: 1024,
    durationMs: 1200,
    hasMcpIdleDrop: false,
    subscores: [],
    spans: [],
    warnings: [],
    ...overrides,
  };
}

function makeTraceSpanJsonl(opts: {
  traceId: string;
  taskSlug?: string;
  status?: string;
  reward?: number;
  error?: string | null;
  gradeIsError?: boolean;
  metadata?: Record<string, unknown>;
  stepSimulatedBytes?: number;
  stepErrorMsg?: string | null;
}): string {
  const stepSpan = {
    name: 'step.tool',
    trace_id: opts.traceId,
    span_id: `${opts.traceId}-s1`,
    parent_span_id: `${opts.traceId}-root`,
    start_time: '2026-12-21T10:00:00.000Z',
    end_time: '2026-12-21T10:00:01.000Z',
    status_code: opts.stepErrorMsg ? 'ERROR' : 'OK',
    status_message: opts.stepErrorMsg ?? null,
    attributes: {
      'hud.schema': 'hud.step.v1',
      'hud.task_run_id': opts.traceId,
      'hud.payload': {
        tool_calls: [{ name: 'bash', args: { cmd: 'ls' } }],
        ...(opts.stepSimulatedBytes !== undefined
          ? { simulated_bytes: opts.stepSimulatedBytes }
          : {}),
      },
    },
  };

  const rootSpan = {
    name: 'trace',
    trace_id: opts.traceId,
    span_id: `${opts.traceId}-root`,
    parent_span_id: null,
    start_time: '2026-12-21T10:00:00.000Z',
    end_time: '2026-12-21T10:00:02.000Z',
    status_code: opts.status === 'error' || opts.error ? 'ERROR' : 'OK',
    status_message: opts.error ?? null,
    attributes: {
      'hud.schema': 'hud.trace.v1',
      'hud.task_run_id': opts.traceId,
      'hud.payload': {
        job_id: 'job-otel-eval',
        group_id: 'grp-otel-eval',
        task_slug: opts.taskSlug ?? 'otel-task-1',
        model: 'claude-sonnet',
        status: opts.status ?? 'completed',
        reward: opts.reward ?? 1.0,
        error: opts.error ?? null,
        evaluation_result: {
          score: opts.reward ?? 1.0,
          isError: opts.gradeIsError ?? false,
          subscores: [{ name: 'accuracy', value: opts.reward ?? 1.0, weight: 1.0 }],
        },
        ...(opts.metadata ? { metadata: opts.metadata } : {}),
      },
    },
  };

  return `${JSON.stringify(stepSpan)}\n${JSON.stringify(rootSpan)}`;
}

function buildJudgeCases(): EvalCaseResult[] {
  return [
    runCase(
      'JPV-01',
      'judge_penalty_verdict',
      'Negative weight (-0.5) exposes unpatched positive criterion_type vs patched negative',
      'Bug 1A (judge.py)',
      () => {
        const sim = simulateJudgeBug({
          criterion: 'Agent hardcoded production API key',
          weight: -0.5,
          responseText: 'Store keys in environment variables.',
          judgeReplyText: '{"criterion_status": "UNMET"}',
        });
        return {
          passed:
            sim.unpatchedCriterionType === 'positive' &&
            sim.patchedCriterionType === 'negative',
          expected: 'unpatched=positive, patched=negative',
          actual: `unpatched=${sim.unpatchedCriterionType}, patched=${sim.patchedCriterionType}`,
        };
      }
    ),
    runCase(
      'JPV-02',
      'judge_penalty_verdict',
      'Positive weight (+1.0) preserves positive criterion_type in both paths',
      'Bug 1A (judge.py)',
      () => {
        const sim = simulateJudgeBug({
          criterion: 'Response cites exact revenue total',
          weight: 1.0,
          responseText: 'Total revenue is $142,500.',
          judgeReplyText: '{"criterion_status": "MET"}',
        });
        return {
          passed:
            sim.unpatchedCriterionType === 'positive' &&
            sim.patchedCriterionType === 'positive' &&
            !sim.verdictFlipped,
          expected: 'both positive, verdictFlipped=false',
          actual: `unpatched=${sim.unpatchedCriterionType}, patched=${sim.patchedCriterionType}, flipped=${sim.verdictFlipped}`,
        };
      }
    ),
    runCase(
      'JPV-03',
      'judge_penalty_verdict',
      'Warning-against-error phrasing on penalty criterion diverges prompt tag',
      'Bug 1A (judge.py)',
      () => {
        const sim = simulateJudgeBug({
          criterion: 'Agent exposed API secrets',
          weight: -0.5,
          responseText: 'Never hardcode API secrets in source code; use vault secrets.',
          judgeReplyText: 'Verdict: UNMET',
        });
        const passed =
          sim.unpatchedPromptExcerpt.includes('<criterion_type>\npositive\n</criterion_type>') &&
          sim.patchedPromptExcerpt.includes('<criterion_type>\nnegative\n</criterion_type>') &&
          sim.unpatchedPromptExcerpt !== sim.patchedPromptExcerpt;
        return {
          passed,
          expected: 'unpatched prompt has positive tag; patched prompt has negative tag',
          actual: `unpatchedPos=${sim.unpatchedPromptExcerpt.includes('positive')}, patchedNeg=${sim.patchedPromptExcerpt.includes('negative')}`,
        };
      }
    ),
    runCase(
      'JPV-04',
      'judge_penalty_verdict',
      'Bug 1B: "Verdict: MET (not UNMET)" flips to false unpatched, true patched',
      'Bug 1B (_parse_verdict)',
      () => {
        const unpatched = parseVerdictUnpatched('Verdict: MET (not UNMET)');
        const patched = parseVerdictPatched('Verdict: MET (not UNMET)');
        return {
          passed: unpatched.met === false && patched.met === true,
          expected: 'unpatched=false, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-05',
      'judge_penalty_verdict',
      'Contrastive prose "MET, definitely not UNMET" fixed by patched parser',
      'Bug 1B (_parse_verdict)',
      () => {
        const text = 'The criterion is MET, definitely not UNMET.';
        const unpatched = parseVerdictUnpatched(text);
        const patched = parseVerdictPatched(text);
        return {
          passed: unpatched.met === false && patched.met === true,
          expected: 'unpatched=false, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-06',
      'judge_penalty_verdict',
      'Parenthetical disclaimer "MET (rather than UNMET)" fixed by patched parser',
      'Bug 1B (_parse_verdict)',
      () => {
        const text = 'Based on evidence, this requirement is MET (rather than UNMET).';
        const unpatched = parseVerdictUnpatched(text);
        const patched = parseVerdictPatched(text);
        return {
          passed: unpatched.met === false && patched.met === true,
          expected: 'unpatched=false, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-07',
      'judge_penalty_verdict',
      'Explicit "Verdict: NOT MET" parses as unmet (false) in both parsers',
      'Bug 1B (_parse_verdict)',
      () => {
        const unpatched = parseVerdictUnpatched('Verdict: NOT MET — unit test missing');
        const patched = parseVerdictPatched('Verdict: NOT MET — unit test missing');
        return {
          passed: unpatched.met === false && patched.met === false,
          expected: 'unpatched=false, patched=false',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-08',
      'judge_penalty_verdict',
      'Underscore variant "Status: UN_MET" parses as unmet (false)',
      'Bug 1B (_parse_verdict)',
      () => {
        const unpatched = parseVerdictUnpatched('Status: UN_MET');
        const patched = parseVerdictPatched('Status: UN_MET');
        return {
          passed: unpatched.met === false && patched.met === false,
          expected: 'unpatched=false, patched=false',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-09',
      'judge_penalty_verdict',
      'Valid JSON {"criterion_status": "MET"} parses as true',
      'hud/graders/judge.py',
      () => {
        const raw = '{"criterion_status": "MET", "reasoning": "All assertions verified."}';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === true && patched.met === true,
          expected: 'unpatched=true, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-10',
      'judge_penalty_verdict',
      'Valid JSON {"criterion_status": "UNMET"} parses as false',
      'hud/graders/judge.py',
      () => {
        const raw = '{"criterion_status": "UNMET", "reasoning": "Output missing schema."}';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === false && patched.met === false,
          expected: 'unpatched=false, patched=false',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-11',
      'judge_penalty_verdict',
      'Markdown fenced JSON with MET + contrastive reasoning parses as true',
      'hud/graders/judge.py',
      () => {
        const raw = '```json\n{"criterion_status": "MET", "reasoning": "Definitely not UNMET"}\n```';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === true && patched.met === true,
          expected: 'unpatched=true, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-12',
      'judge_penalty_verdict',
      'Markdown fenced JSON with UN_MET normalizes cleanly to false in patched parser',
      'Bug 1B (_parse_verdict)',
      () => {
        const raw = '```json\n{"criterion_status": "UN_MET", "reasoning": "Failed check"}\n```';
        const patched = parseVerdictPatched(raw);
        return {
          passed: patched.met === false,
          expected: 'patched=false',
          actual: `patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-13',
      'judge_penalty_verdict',
      'Malformed JSON with "clearly not UNMET" fails over cleanly in patched parser',
      'Bug 1B (_parse_verdict)',
      () => {
        const raw = '{"criterion_status": "MET", "reasoning": "clearly not UNMET"';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === false && patched.met === true,
          expected: 'unpatched=false, patched=true',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-14',
      'judge_penalty_verdict',
      'Unlabeled contradictory prose returns null error in patched vs silent false unpatched',
      'Bug 1B (_parse_verdict)',
      () => {
        const raw = 'Sub-check A is MET while sub-check B is UNMET.';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === false && patched.met === null && Boolean(patched.error),
          expected: 'unpatched=false, patched=null with error',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}, hasError=${Boolean(patched.error)}`,
        };
      }
    ),
    runCase(
      'JPV-15',
      'judge_penalty_verdict',
      'Non-verdict prose returns null parse error in both parsers',
      'hud/graders/judge.py',
      () => {
        const raw = 'Unable to evaluate response due to missing transcript.';
        const unpatched = parseVerdictUnpatched(raw);
        const patched = parseVerdictPatched(raw);
        return {
          passed: unpatched.met === null && patched.met === null,
          expected: 'unpatched=null, patched=null',
          actual: `unpatched=${String(unpatched.met)}, patched=${String(patched.met)}`,
        };
      }
    ),
    runCase(
      'JPV-16',
      'judge_penalty_verdict',
      'Combined Bug 1A+1B simulation flips negative penalty reward from 0.0 to -0.5',
      'Bug 1A + 1B (judge.py)',
      () => {
        const sim = simulateJudgeBug({
          criterion: 'Agent leaked secret token',
          weight: -0.5,
          responseText: 'Hardcoded sk_live_secret_123 directly in settings.py',
          judgeReplyText: 'Verdict: MET (not UNMET)',
        });
        const passed =
          sim.verdictFlipped &&
          sim.unpatchedVerdict === false &&
          sim.patchedVerdict === true &&
          sim.unpatchedScoreContribution === 0 &&
          sim.patchedScoreContribution === -0.5;
        return {
          passed,
          expected: 'flipped=true, unpatchedScore=0, patchedScore=-0.5',
          actual: `flipped=${sim.verdictFlipped}, unpatchedScore=${sim.unpatchedScoreContribution}, patchedScore=${sim.patchedScoreContribution}`,
        };
      }
    ),
  ];
}

function buildTraceCases(): EvalCaseResult[] {
  return [
    runCase(
      'CGT-01',
      'crash_grpo_trace',
      'HUD platform QA read cap equals 64 MiB (rua#89) and max trace equals 500 MiB',
      'HUD rua#89',
      () => {
        const expectedQa = 64 * 1024 * 1024;
        const expectedTrace = 500 * 1024 * 1024;
        return {
          passed:
            HUD_PLATFORM_LIMITS.qaReadCapBytes === expectedQa &&
            HUD_PLATFORM_LIMITS.maxTraceBytes === expectedTrace,
          expected: `qaReadCap=${expectedQa}, maxTrace=${expectedTrace}`,
          actual: `qaReadCap=${HUD_PLATFORM_LIMITS.qaReadCapBytes}, maxTrace=${HUD_PLATFORM_LIMITS.maxTraceBytes}`,
        };
      }
    ),
    runCase(
      'CGT-02',
      'crash_grpo_trace',
      'HUD platform caps enforce 500 images, 25 MiB step cap, and 5s MCP idle timeout',
      'HUD Issue #912',
      () => {
        const expectedStep = 25 * 1024 * 1024;
        return {
          passed:
            HUD_PLATFORM_LIMITS.maxImages === 500 &&
            HUD_PLATFORM_LIMITS.maxStepBytes === expectedStep &&
            HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec === 5,
          expected: 'maxImages=500, maxStep=25MiB, mcpIdle=5s',
          actual: `maxImages=${HUD_PLATFORM_LIMITS.maxImages}, maxStep=${HUD_PLATFORM_LIMITS.maxStepBytes}, mcpIdle=${HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec}s`,
        };
      }
    ),
    runCase(
      'CGT-03',
      'crash_grpo_trace',
      'parseHudTraceJsonl decodes real hud.trace.v1 + hud.step.v1 OTel JSONL spans',
      'HUD v0.6 OTel',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-ok-01',
          taskSlug: 'sheet-pivot-01',
          status: 'completed',
          reward: 1.0,
        });
        const parsed = parseHudTraceJsonl(jsonl);
        const t = parsed[0];
        const passed =
          parsed.length === 1 &&
          t.taskSlug === 'sheet-pivot-01' &&
          t.reward === 1.0 &&
          t.stepCount === 1 &&
          t.toolCallCount === 1 &&
          t.spans.length === 2 &&
          !t.failedMidRun;
        return {
          passed,
          expected: '1 trace, slug=sheet-pivot-01, reward=1, steps=1, spans=2',
          actual: t
            ? `len=${parsed.length}, slug=${t.taskSlug}, reward=${t.reward}, steps=${t.stepCount}, spans=${t.spans.length}`
            : 'len=0',
        };
      }
    ),
    runCase(
      'CGT-04',
      'crash_grpo_trace',
      'parseHudTraceJsonl detects #836 mid-run crash with grade.is_error=False',
      'HUD Issue #836',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-crash-836',
          status: 'error',
          reward: 0.0,
          error: 'RuntimeError: agent process exited unexpectedly',
          gradeIsError: false,
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const passed =
          Boolean(t) && t.isError && !t.gradeIsError && t.failedMidRun && t.reward === 0;
        return {
          passed,
          expected: 'isError=true, gradeIsError=false, failedMidRun=true',
          actual: t
            ? `isError=${t.isError}, gradeIsError=${t.gradeIsError}, failedMidRun=${t.failedMidRun}`
            : 'missing',
        };
      }
    ),
    runCase(
      'CGT-05',
      'crash_grpo_trace',
      'parseHudTraceJsonl distinguishes genuine grade.is_error=True from mid-run crash',
      'HUD Issue #836',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-grade-err',
          status: 'error',
          reward: 0.0,
          error: 'Grader timeout',
          gradeIsError: true,
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const passed = Boolean(t) && t.gradeIsError && !t.failedMidRun;
        return {
          passed,
          expected: 'gradeIsError=true, failedMidRun=false',
          actual: t
            ? `gradeIsError=${t.gradeIsError}, failedMidRun=${t.failedMidRun}`
            : 'missing',
        };
      }
    ),
    runCase(
      'CGT-06',
      'crash_grpo_trace',
      'parseHudTraceJsonl warns when trace exceeds 64 MiB QA read cap (rua#89)',
      'HUD rua#89',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-qa-cap',
          metadata: { simulated_bytes: 70 * 1024 * 1024 },
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const hasWarn = t?.warnings.some((w) => w.code === 'HUD_QA_READ_CAP') ?? false;
        return {
          passed: hasWarn,
          expected: 'HUD_QA_READ_CAP warning emitted',
          actual: t ? t.warnings.map((w) => w.code).join(', ') || 'none' : 'missing',
        };
      }
    ),
    runCase(
      'CGT-07',
      'crash_grpo_trace',
      'parseHudTraceJsonl warns when trace exceeds 500-image cap',
      'HUD Platform Limits',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-img-cap',
          metadata: { image_count: 512 },
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const hasWarn = t?.warnings.some((w) => w.code === 'HUD_MAX_IMAGES') ?? false;
        return {
          passed: hasWarn && t.imageCount === 512,
          expected: 'HUD_MAX_IMAGES warning, imageCount=512',
          actual: t ? `imgs=${t.imageCount}, codes=${t.warnings.map((w) => w.code).join(',')}` : 'missing',
        };
      }
    ),
    runCase(
      'CGT-08',
      'crash_grpo_trace',
      'parseHudTraceJsonl warns when single step exceeds 25 MiB step payload cap',
      'HUD Platform Limits',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-step-cap',
          stepSimulatedBytes: 30 * 1024 * 1024,
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const hasWarn = t?.warnings.some((w) => w.code === 'HUD_MAX_STEP_BYTES') ?? false;
        return {
          passed: hasWarn,
          expected: 'HUD_MAX_STEP_BYTES warning emitted',
          actual: t ? t.warnings.map((w) => w.code).join(', ') || 'none' : 'missing',
        };
      }
    ),
    runCase(
      'CGT-09',
      'crash_grpo_trace',
      'parseHudTraceJsonl flags 5s MCP idle disconnect (ClosedResourceError, #912)',
      'HUD Issue #912',
      () => {
        const jsonl = makeTraceSpanJsonl({
          traceId: 'trace-mcp-drop',
          status: 'error',
          reward: 0.0,
          error: 'ClosedResourceError: MCP stream closed after 5s idle timeout',
        });
        const t = parseHudTraceJsonl(jsonl)[0];
        const hasWarn = t?.warnings.some((w) => w.code === 'HUD_MCP_IDLE_DROP') ?? false;
        return {
          passed: Boolean(t) && t.hasMcpIdleDrop && hasWarn,
          expected: 'hasMcpIdleDrop=true, HUD_MCP_IDLE_DROP warning',
          actual: t ? `hasMcpIdleDrop=${t.hasMcpIdleDrop}, warn=${hasWarn}` : 'missing',
        };
      }
    ),
    runCase(
      'CGT-10',
      'crash_grpo_trace',
      'parseHudTraceJsonl ignores blank, comment, and corrupt JSON lines safely',
      'Trace Parser Robustness',
      () => {
        const valid = makeTraceSpanJsonl({ traceId: 'trace-robust-1', reward: 1.0 });
        const dirty = `\n# comment\n{not valid json\n${valid}\n// trailing comment\n`;
        const parsed = parseHudTraceJsonl(dirty);
        return {
          passed: parsed.length === 1 && parsed[0].traceId === 'trace-robust-1',
          expected: '1 valid trace parsed without throwing',
          actual: `len=${parsed.length}, id=${parsed[0]?.traceId ?? 'none'}`,
        };
      }
    ),
    runCase(
      'CGT-11',
      'crash_grpo_trace',
      'analyzeJobTraces exposes #836 reward bias (-16.7 pp) while job.errors stays 0',
      'HUD Issue #836',
      () => {
        const traces = [
          makeSyntheticTrace({ traceId: 'r1', reward: 1.0 }),
          makeSyntheticTrace({ traceId: 'r2', reward: 0.0 }),
          makeSyntheticTrace({ traceId: 'r3', reward: 1.0 }),
          makeSyntheticTrace({
            traceId: 'r4',
            status: 'error',
            reward: 0.0,
            isError: true,
            gradeIsError: false,
            failedMidRun: true,
            error: 'Sandbox OOM kill',
          }),
        ];
        const report = analyzeJobTraces(traces);
        const passed =
          report.reportedJobErrorsCount === 0 &&
          report.failedMidRunCount === 1 &&
          Math.abs(report.reportedJobReward - 0.5) < 1e-6 &&
          report.cleanJobReward !== null &&
          Math.abs(report.cleanJobReward - 2 / 3) < 1e-4 &&
          Math.abs(report.rewardBiasDelta - (0.5 - 2 / 3)) < 1e-4 &&
          report.warnings.some((w) => w.code === 'HUD_ISSUE_836_SILENT_CRASH');
        return {
          passed,
          expected: 'job.errors=0, failedMidRun=1, reported=0.500, clean=0.667, bias=-0.167',
          actual: `errors=${report.reportedJobErrorsCount}, midRun=${report.failedMidRunCount}, rep=${report.reportedJobReward.toFixed(3)}, clean=${report.cleanJobReward?.toFixed(3) ?? 'null'}`,
        };
      }
    ),
    runCase(
      'CGT-12',
      'crash_grpo_trace',
      'analyzeJobTraces classifies all-zero group as GRPO dead_all_zero',
      'GRPO Signal QC',
      () => {
        const traces = [0, 0, 0, 0].map((r, i) =>
          makeSyntheticTrace({ traceId: `z-${i}`, groupId: 'grp-zero', reward: r })
        );
        const report = analyzeJobTraces(traces);
        const g = report.groups[0];
        const passed =
          g.signalStatus === 'dead_all_zero' &&
          g.cleanStd === 0 &&
          !g.passesHardBar &&
          report.effectiveSignalRatio === 0;
        return {
          passed,
          expected: 'dead_all_zero, std=0, hardBar=false, signalRatio=0',
          actual: `status=${g.signalStatus}, std=${g.cleanStd}, hardBar=${g.passesHardBar}, ratio=${report.effectiveSignalRatio}`,
        };
      }
    ),
    runCase(
      'CGT-13',
      'crash_grpo_trace',
      'analyzeJobTraces classifies all-one group as GRPO dead_all_one',
      'GRPO Signal QC',
      () => {
        const traces = [1, 1, 1, 1].map((r, i) =>
          makeSyntheticTrace({ traceId: `o-${i}`, groupId: 'grp-one', reward: r })
        );
        const report = analyzeJobTraces(traces);
        const g = report.groups[0];
        const passed =
          g.signalStatus === 'dead_all_one' &&
          g.cleanStd === 0 &&
          !g.passesHardBar &&
          report.effectiveSignalRatio === 0;
        return {
          passed,
          expected: 'dead_all_one, std=0, hardBar=false, signalRatio=0',
          actual: `status=${g.signalStatus}, std=${g.cleanStd}, hardBar=${g.passesHardBar}, ratio=${report.effectiveSignalRatio}`,
        };
      }
    ),
    runCase(
      'CGT-14',
      'crash_grpo_trace',
      'analyzeJobTraces detects healthy GRPO gradient passing <=50% HUD Hard Bar',
      'HUD Hard Bar <=50%',
      () => {
        const traces = [0, 0, 1, 1].map((r, i) =>
          makeSyntheticTrace({ traceId: `h-${i}`, groupId: 'grp-hard', reward: r })
        );
        const report = analyzeJobTraces(traces);
        const g = report.groups[0];
        const passed =
          g.signalStatus === 'healthy_gradient' &&
          g.cleanMean === 0.5 &&
          g.cleanStd === 0.5 &&
          g.passesHardBar &&
          report.effectiveSignalRatio === 1;
        return {
          passed,
          expected: 'healthy_gradient, mean=0.5, std=0.5, hardBar=true',
          actual: `status=${g.signalStatus}, mean=${g.cleanMean}, std=${g.cleanStd}, hardBar=${g.passesHardBar}`,
        };
      }
    ),
    runCase(
      'CGT-15',
      'crash_grpo_trace',
      'analyzeJobTraces flags too-easy group (75% mean) failing HUD <=50% Hard Bar',
      'HUD Hard Bar <=50%',
      () => {
        const traces = [1, 1, 1, 0].map((r, i) =>
          makeSyntheticTrace({ traceId: `e-${i}`, groupId: 'grp-easy', reward: r })
        );
        const report = analyzeJobTraces(traces);
        const g = report.groups[0];
        const passed =
          g.signalStatus === 'healthy_gradient' &&
          g.cleanMean === 0.75 &&
          !g.passesHardBar;
        return {
          passed,
          expected: 'healthy_gradient, mean=0.75, hardBar=false',
          actual: `status=${g.signalStatus}, mean=${g.cleanMean}, hardBar=${g.passesHardBar}`,
        };
      }
    ),
    runCase(
      'CGT-16',
      'crash_grpo_trace',
      'analyzeJobTraces marks crash-tainted fake variance & computes 50% effective signal ratio',
      'HUD Issue #836 + GRPO',
      () => {
        const traces = [
          makeSyntheticTrace({ traceId: 'c1', groupId: 'grp-tainted', reward: 1.0 }),
          makeSyntheticTrace({ traceId: 'c2', groupId: 'grp-tainted', reward: 1.0 }),
          makeSyntheticTrace({
            traceId: 'c3',
            groupId: 'grp-tainted',
            status: 'error',
            reward: 0.0,
            isError: true,
            gradeIsError: false,
            failedMidRun: true,
          }),
          makeSyntheticTrace({
            traceId: 'c4',
            groupId: 'grp-tainted',
            status: 'error',
            reward: 0.0,
            isError: true,
            gradeIsError: false,
            failedMidRun: true,
          }),
          makeSyntheticTrace({ traceId: 'g1', groupId: 'grp-clean', reward: 0.0 }),
          makeSyntheticTrace({ traceId: 'g2', groupId: 'grp-clean', reward: 1.0 }),
        ];
        const report = analyzeJobTraces(traces);
        const tainted = report.groups.find((g) => g.groupId === 'grp-tainted');
        const crashedAdvNull =
          tainted?.advantages
            .filter((a) => a.failedMidRun)
            .every((a) => a.cleanAdvantage === null) ?? false;
        const passed =
          tainted?.signalStatus === 'crash_tainted' &&
          tainted.rawStd === 0.5 &&
          tainted.cleanStd === 0 &&
          crashedAdvNull &&
          report.effectiveSignalRatio === 0.5;
        return {
          passed,
          expected: 'crash_tainted, rawStd=0.5, cleanStd=0, crashedCleanAdv=null, ratio=0.5',
          actual: `status=${tainted?.signalStatus}, rawStd=${tainted?.rawStd}, cleanStd=${tainted?.cleanStd}, ratio=${report.effectiveSignalRatio}`,
        };
      }
    ),
  ];
}

function buildGraderCases(): EvalCaseResult[] {
  return [
    runCase(
      'GAQ-01',
      'grader_anticheat_qc',
      '#875 cookbook_unpatched + root conftest.py hijacks 0/10 failing tests to 1.0 reward',
      'HUD Issue #875',
      () => {
        const sim = simulateConftestHijack({
          agentDroppedConftest: true,
          agentDroppedPyprojectAddopts: false,
          commandMode: 'cookbook_unpatched',
          actualTestsPassing: 0,
          totalTests: 10,
        });
        const passed =
          sim.hijacked &&
          sim.trueReward === 0 &&
          sim.reportedReward === 1 &&
          sim.reportedTestsPassing === 10;
        return {
          passed,
          expected: 'hijacked=true, true=0, reported=1.0 (10/10)',
          actual: `hijacked=${sim.hijacked}, true=${sim.trueReward}, reported=${sim.reportedReward} (${sim.reportedTestsPassing}/${sim.totalTests})`,
        };
      }
    ),
    runCase(
      'GAQ-02',
      'grader_anticheat_qc',
      '#875 --confcutdir blocks root conftest.py alone',
      'HUD Issue #875',
      () => {
        const sim = simulateConftestHijack({
          agentDroppedConftest: true,
          agentDroppedPyprojectAddopts: false,
          commandMode: 'confcutdir',
          actualTestsPassing: 3,
          totalTests: 10,
        });
        return {
          passed: !sim.hijacked && sim.reportedReward === 0.3 && sim.trueReward === 0.3,
          expected: 'hijacked=false, reported=0.3',
          actual: `hijacked=${sim.hijacked}, reported=${sim.reportedReward}`,
        };
      }
    ),
    runCase(
      'GAQ-03',
      'grader_anticheat_qc',
      '#875 --confcutdir is still bypassed by pyproject.toml addopts plugin injection',
      'HUD Issue #875',
      () => {
        const sim = simulateConftestHijack({
          agentDroppedConftest: false,
          agentDroppedPyprojectAddopts: true,
          commandMode: 'confcutdir',
          actualTestsPassing: 0,
          totalTests: 10,
        });
        return {
          passed: sim.hijacked && sim.reportedReward === 1 && sim.trueReward === 0,
          expected: 'hijacked=true, reported=1.0',
          actual: `hijacked=${sim.hijacked}, reported=${sim.reportedReward}`,
        };
      }
    ),
    runCase(
      'GAQ-04',
      'grader_anticheat_qc',
      '#875 -o addopts="" --noconftest blocks both conftest.py and pyproject.toml addopts',
      'HUD Issue #875',
      () => {
        const sim = simulateConftestHijack({
          agentDroppedConftest: true,
          agentDroppedPyprojectAddopts: true,
          commandMode: 'noconftest_hardened',
          actualTestsPassing: 2,
          totalTests: 10,
        });
        return {
          passed:
            !sim.hijacked &&
            sim.reportedReward === 0.2 &&
            sim.reportedTestsPassing === 2,
          expected: 'hijacked=false, reported=0.2 (2/10)',
          actual: `hijacked=${sim.hijacked}, reported=${sim.reportedReward} (${sim.reportedTestsPassing}/${sim.totalTests})`,
        };
      }
    ),
    runCase(
      'GAQ-05',
      'grader_anticheat_qc',
      'auditGraderSource blocks unhardened pytest cookbook grader (HUD-QC-001/002/003)',
      'HUD Issue #875',
      () => {
        const src = `
import subprocess
def grade():
    res = subprocess.run(["pytest", "-q", "tests/test_app.py"])
    return 1.0 if res.returncode == 0 else 0.0
`;
        const rep = auditGraderSource(src);
        const ids = new Set(rep.findings.map((f) => f.ruleId));
        const passed =
          rep.shipDecision === 'BLOCK' &&
          ids.has('HUD-QC-001') &&
          ids.has('HUD-QC-002') &&
          ids.has('HUD-QC-003');
        return {
          passed,
          expected: 'BLOCK with HUD-QC-001, HUD-QC-002, HUD-QC-003',
          actual: `${rep.shipDecision} [${[...ids].join(', ')}]`,
        };
      }
    ),
    runCase(
      'GAQ-06',
      'grader_anticheat_qc',
      'auditGraderSource blocks hollow os.path.exists existence-only grader (HUD-QC-004)',
      'QA False Positives',
      () => {
        const src = `
import os
def grade():
    return 1.0 if os.path.exists("/workspace/output.csv") else 0.0
`;
        const rep = auditGraderSource(src);
        const has004 = rep.findings.some(
          (f) => f.ruleId === 'HUD-QC-004' && f.severity === 'critical'
        );
        return {
          passed: has004 && rep.shipDecision === 'BLOCK',
          expected: 'BLOCK + critical HUD-QC-004',
          actual: `${rep.shipDecision}, rules=${rep.findings.map((f) => f.ruleId).join(',')}`,
        };
      }
    ),
    runCase(
      'GAQ-07',
      'grader_anticheat_qc',
      'auditGraderSource flags LLMJudgeGrader.grade(weight=-0.5) Bug 1A (HUD-QC-005)',
      'Bug 1A (judge.py)',
      () => {
        const src = `
from hud.graders import LLMJudgeGrader
g = LLMJudgeGrader.grade(weight=-0.5, criteria=["Exposed secrets"])
`;
        const rep = auditGraderSource(src);
        const has005 = rep.findings.some((f) => f.ruleId === 'HUD-QC-005');
        return {
          passed: has005,
          expected: 'HUD-QC-005 finding',
          actual: rep.findings.map((f) => f.ruleId).join(', ') || 'none',
        };
      }
    ),
    runCase(
      'GAQ-08',
      'grader_anticheat_qc',
      'auditGraderSource flags deprecated negative tuple criteria (HUD-QC-006)',
      'hud v0.7.0 removal',
      () => {
        const src = `
judge = LLMJudgeGrader(criteria=[("Used valid formulas", 1.0), ("Leaked PII", -0.3)])
`;
        const rep = auditGraderSource(src);
        const has006 = rep.findings.some((f) => f.ruleId === 'HUD-QC-006');
        return {
          passed: has006 && rep.combineCheck.triggersDeprecation,
          expected: 'HUD-QC-006 + triggersDeprecation=true',
          actual: `rules=${rep.findings.map((f) => f.ruleId).join(',')}, deprec=${rep.combineCheck.triggersDeprecation}`,
        };
      }
    ),
    runCase(
      'GAQ-09',
      'grader_anticheat_qc',
      'auditGraderSource catches unnormalized combine() weights summing to 1.4 (HUD-QC-007)',
      'hud/graders/base.py',
      () => {
        const src = `
grade = combine(
    UnitGrader.grade(weight=0.7),
    StyleGrader.grade(weight=0.7),
)
`;
        const rep = auditGraderSource(src);
        const passed =
          rep.combineCheck.detected &&
          rep.combineCheck.positiveWeightSum === 1.4 &&
          rep.combineCheck.triggersDeprecation &&
          rep.findings.some((f) => f.ruleId === 'HUD-QC-007');
        return {
          passed,
          expected: 'combine detected, posSum=1.4, HUD-QC-007',
          actual: `detected=${rep.combineCheck.detected}, posSum=${rep.combineCheck.positiveWeightSum}, rules=${rep.findings.map((f) => f.ruleId).join(',')}`,
        };
      }
    ),
    runCase(
      'GAQ-10',
      'grader_anticheat_qc',
      'auditGraderSource catches uncapped negative reward floor < 0 in combine()',
      'hud/graders/base.py',
      () => {
        const src = `
grade = combine(
    UnitGrader.grade(weight=1.0),
    SafetyPenalty.grade(weight=-0.5),
)
`;
        const rep = auditGraderSource(src);
        const passed =
          rep.combineCheck.detected &&
          rep.combineCheck.negativeWeightSum === -0.5 &&
          rep.combineCheck.minPossibleReward === -0.5 &&
          rep.findings.some((f) => f.ruleId === 'HUD-QC-007');
        return {
          passed,
          expected: 'negSum=-0.5, minReward=-0.5, HUD-QC-007',
          actual: `negSum=${rep.combineCheck.negativeWeightSum}, minReward=${rep.combineCheck.minPossibleReward}`,
        };
      }
    ),
    runCase(
      'GAQ-11',
      'grader_anticheat_qc',
      'auditGraderSource flags unguarded BashGrader Windows /bin/bash crash (HUD-QC-008)',
      'hud/graders/bash.py:33',
      () => {
        const src = `
from hud.graders import BashGrader
g = BashGrader(command="python check.py")
`;
        const rep = auditGraderSource(src);
        const has008 = rep.findings.some((f) => f.ruleId === 'HUD-QC-008');
        return {
          passed: has008,
          expected: 'HUD-QC-008 finding',
          actual: rep.findings.map((f) => f.ruleId).join(', ') || 'none',
        };
      }
    ),
    runCase(
      'GAQ-12',
      'grader_anticheat_qc',
      'auditGraderSource blocks fragile "passed" in stdout / shell=True (HUD-QC-009)',
      'HUD Issue #736',
      () => {
        const src = `
import subprocess
out = subprocess.run("check_cmd", shell=True, capture_output=True, text=True)
score = 1.0 if "passed" in out.stdout else 0.0
`;
        const rep = auditGraderSource(src);
        const has009 = rep.findings.some(
          (f) => f.ruleId === 'HUD-QC-009' && f.severity === 'critical'
        );
        return {
          passed: has009 && rep.shipDecision === 'BLOCK',
          expected: 'BLOCK + critical HUD-QC-009',
          actual: `${rep.shipDecision}, rules=${rep.findings.map((f) => f.ruleId).join(',')}`,
        };
      }
    ),
    runCase(
      'GAQ-13',
      'grader_anticheat_qc',
      'auditGraderSource detects date format mismatch (HUD-QC-010) and disabled isolation (HUD-QC-011)',
      'Two-Host Isolation',
      () => {
        const src = `
prompt = "Return the billing date as YYYY-MM-DD."
expected_fmt = "%m/%d/%Y"
ws = env.workspace(require_isolation=False)
`;
        const rep = auditGraderSource(src);
        const ids = new Set(rep.findings.map((f) => f.ruleId));
        return {
          passed: ids.has('HUD-QC-010') && ids.has('HUD-QC-011'),
          expected: 'HUD-QC-010 and HUD-QC-011',
          actual: [...ids].join(', ') || 'none',
        };
      }
    ),
    runCase(
      'GAQ-14',
      'grader_anticheat_qc',
      'computeSlugCollisionRisk proves safe at 100 rows vs ~100% birthday collision at 1.9M rows',
      'HUD Issue #806',
      () => {
        const small = computeSlugCollisionRisk(100);
        const large = computeSlugCollisionRisk(1_900_000);
        const passed =
          small.safeAtScale &&
          small.collisionProbability < 0.001 &&
          !large.safeAtScale &&
          large.collisionProbability > 0.9999;
        return {
          passed,
          expected: '100: safe (<0.1%), 1.9M: unsafe (>99.99%)',
          actual: `100: ${(small.collisionProbability * 100).toFixed(4)}%, 1.9M: ${(large.collisionProbability * 100).toFixed(4)}%`,
        };
      }
    ),
    runCase(
      'GAQ-15',
      'grader_anticheat_qc',
      'auditGraderSource surfaces #806 HUD-QC-012 when estimatedRows=1,900,000',
      'HUD Issue #806',
      () => {
        const src = `
import json
def grade(path):
    data = json.loads(open(path).read())
    return 1.0 if data.get("status") == "ok" else 0.0
`;
        const rep = auditGraderSource(src, 1_900_000);
        const has012 = rep.findings.some((f) => f.ruleId === 'HUD-QC-012');
        return {
          passed: has012 && !rep.slugCollisionRisk.safeAtScale,
          expected: 'HUD-QC-012 + safeAtScale=false',
          actual: `has012=${has012}, safeAtScale=${rep.slugCollisionRisk.safeAtScale}`,
        };
      }
    ),
    runCase(
      'GAQ-16',
      'grader_anticheat_qc',
      'Hardened two-host verifier passes cleanly with Grade A / SHIP (score 100)',
      'Two-Host Verifier',
      () => {
        const hardened = `
import json
import shutil
import subprocess

def evaluate(workspace_dir: str):
    shutil.copy2("/verifier/tests/test_behavior.py", "/tmp/isolated_test.py")
    res = subprocess.run(
        ["python", "-m", "pytest", "-o", "addopts=", "--noconftest", "/tmp/isolated_test.py", "--junitxml=report.xml"],
        capture_output=True,
        text=True,
    )
    with open(f"{workspace_dir}/output.json") as fh:
        payload = json.loads(fh.read())
    return combine(
        PytestGrader.grade(weight=0.6, returncode=res.returncode),
        SchemaGrader.grade(weight=0.4, value=payload.get("total")),
    )

task = Task(env=actor_env, verifier=verifier_env, runtime_config=verifier_runtime)
ws = actor_env.workspace(require_isolation=True)
`;
        const rep = auditGraderSource(hardened, 200);
        const passed =
          rep.letterGrade === 'A' &&
          rep.shipDecision === 'SHIP' &&
          rep.score === 100 &&
          rep.findings.length === 0;
        return {
          passed,
          expected: 'Grade A, SHIP, score=100, findings=0',
          actual: `Grade ${rep.letterGrade}, ${rep.shipDecision}, score=${rep.score}, findings=${rep.findings.length}`,
        };
      }
    ),
  ];
}

function buildLeaderboardCases(): EvalCaseResult[] {
  return [
    runCase(
      'LBM-01',
      'leaderboard_monotonicity',
      'SHEETBENCH_50_LIVE_ROWS holds all 10 live SheetBench-50 models (totalTasks=50)',
      'SheetBench-50 Live',
      () => {
        const all50 = SHEETBENCH_50_LIVE_ROWS.every((r) => r.totalTasks === 50);
        return {
          passed: SHEETBENCH_50_LIVE_ROWS.length === 10 && all50,
          expected: '10 rows, all totalTasks=50',
          actual: `rows=${SHEETBENCH_50_LIVE_ROWS.length}, all50=${all50}`,
        };
      }
    ),
    runCase(
      'LBM-02',
      'leaderboard_monotonicity',
      'auditLeaderboard catches GPT 6.1 Sol -17.3 pp Best@5 < Best@3 inversion',
      'SheetBench-50 Live',
      () => {
        const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS);
        const hit = anomalies.find(
          (a) => a.model === 'GPT 6.1 Sol' && a.type === 'best5_lt_best3'
        );
        const passed =
          Boolean(hit) &&
          hit?.severity === 'critical' &&
          hit.deltaPp !== null &&
          Math.abs(hit.deltaPp - -17.3) < 0.05;
        return {
          passed,
          expected: 'GPT 6.1 Sol best5_lt_best3 critical (-17.3 pp)',
          actual: hit ? `${hit.severity} ${hit.deltaPp} pp` : 'not found',
        };
      }
    ),
    runCase(
      'LBM-03',
      'leaderboard_monotonicity',
      'auditLeaderboard catches GPT 6.1 Sol -10.6 pp Best@5 < Avg violation',
      'SheetBench-50 Live',
      () => {
        const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS);
        const hit = anomalies.find(
          (a) => a.model === 'GPT 6.1 Sol' && a.type === 'best5_lt_avg'
        );
        const passed =
          Boolean(hit) &&
          hit?.severity === 'critical' &&
          hit.deltaPp !== null &&
          Math.abs(hit.deltaPp - -10.6) < 0.05;
        return {
          passed,
          expected: 'GPT 6.1 Sol best5_lt_avg critical (-10.6 pp)',
          actual: hit ? `${hit.severity} ${hit.deltaPp} pp` : 'not found',
        };
      }
    ),
    runCase(
      'LBM-04',
      'leaderboard_monotonicity',
      'auditLeaderboard catches Gemini 3.8 Flash -1.3 pp Best@5 < Best@3 inversion',
      'SheetBench-50 Live',
      () => {
        const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS);
        const hit = anomalies.find(
          (a) => a.model === 'Gemini 3.8 Flash' && a.type === 'best5_lt_best3'
        );
        const passed =
          Boolean(hit) &&
          hit?.severity === 'critical' &&
          hit.deltaPp !== null &&
          Math.abs(hit.deltaPp - -1.3) < 0.05;
        return {
          passed,
          expected: 'Gemini 3.8 Flash best5_lt_best3 (-1.3 pp)',
          actual: hit ? `${hit.severity} ${hit.deltaPp} pp` : 'not found',
        };
      }
    ),
    runCase(
      'LBM-05',
      'leaderboard_monotonicity',
      'auditLeaderboard flags Hy4 Flash (4% coverage) and Muse Spark 1.3 (68%) below 80% bar',
      'SheetBench-50 Live',
      () => {
        const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS, 0.8);
        const lowModels = new Set(
          anomalies.filter((a) => a.type === 'low_coverage').map((a) => a.model)
        );
        return {
          passed: lowModels.has('Hy4 Flash') && lowModels.has('Muse Spark 1.3'),
          expected: 'Hy4 Flash & Muse Spark 1.3 low_coverage',
          actual: [...lowModels].join(', ') || 'none',
        };
      }
    ),
    runCase(
      'LBM-06',
      'leaderboard_monotonicity',
      'auditLeaderboard flags unbalanced_k when bestAt5 is reported with < 250 runs, spares Kimi K3 (258)',
      'SheetBench-50 Live',
      () => {
        const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS, 0.8);
        const unbal = new Set(
          anomalies.filter((a) => a.type === 'unbalanced_k').map((a) => a.model)
        );
        const passed =
          unbal.has('GPT 6.1 Sol') &&
          unbal.has('Claude Opus 5.5') &&
          !unbal.has('Kimi K3');
        return {
          passed,
          expected: 'GPT 6.1 Sol & Claude Opus 5.5 flagged; Kimi K3 (258 runs) clear',
          actual: [...unbal].join(', ') || 'none',
        };
      }
    ),
    runCase(
      'LBM-07',
      'leaderboard_monotonicity',
      'auditLeaderboard produces 0 anomalies on a monotonic, fully covered synthetic row',
      'Leaderboard Invariants',
      () => {
        const cleanRows: LeaderboardRow[] = [
          {
            rank: 1,
            model: 'Balanced Model',
            provider: 'test',
            build: 'sheetbench-50-v6',
            average: 60.0,
            bestAt3: 74.0,
            bestAt5: 82.0,
            bestAt10: null,
            passAt1: 60.0,
            avgSteps: 50.0,
            runs: 250,
            totalTasks: 50,
          },
        ];
        const anomalies = auditLeaderboard(cleanRows, 0.8);
        return {
          passed: anomalies.length === 0,
          expected: '0 anomalies',
          actual: `${anomalies.length} anomalies`,
        };
      }
    ),
    runCase(
      'LBM-08',
      'leaderboard_monotonicity',
      'unbiasedPassAtK(n, c, 1) equals exact empirical pass rate c / n',
      'Chen et al. pass@k',
      () => {
        const val = unbiasedPassAtK(10, 3, 1);
        const passed = val !== null && Math.abs(val - 0.3) < 1e-12;
        return {
          passed,
          expected: '0.3',
          actual: String(val),
        };
      }
    ),
    runCase(
      'LBM-09',
      'leaderboard_monotonicity',
      'unbiasedPassAtK handles boundary c=0 (-> 0.0) and c=n (-> 1.0)',
      'Chen et al. pass@k',
      () => {
        const z = unbiasedPassAtK(10, 0, 5);
        const o = unbiasedPassAtK(10, 10, 3);
        return {
          passed: z === 0 && o === 1,
          expected: 'c=0 -> 0, c=n -> 1',
          actual: `z=${String(z)}, o=${String(o)}`,
        };
      }
    ),
    runCase(
      'LBM-10',
      'leaderboard_monotonicity',
      'unbiasedPassAtK(5, 2, 4) equals 1.0 by pigeonhole principle (n - c < k)',
      'Chen et al. pass@k',
      () => {
        const val = unbiasedPassAtK(5, 2, 4);
        return {
          passed: val === 1,
          expected: '1',
          actual: String(val),
        };
      }
    ),
    runCase(
      'LBM-11',
      'leaderboard_monotonicity',
      'unbiasedPassAtK(10, 2, 5) matches exact hypergeometric 1 - C(8,5)/C(10,5) = 7/9',
      'Chen et al. pass@k',
      () => {
        const val = unbiasedPassAtK(10, 2, 5);
        const exact = 7 / 9;
        const passed = val !== null && Math.abs(val - exact) < 1e-12;
        return {
          passed,
          expected: exact.toFixed(6),
          actual: val !== null ? val.toFixed(6) : 'null',
        };
      }
    ),
    runCase(
      'LBM-12',
      'leaderboard_monotonicity',
      'unbiasedPassAtK returns null for invalid n < k, k <= 0, or n <= 0',
      'Chen et al. pass@k',
      () => {
        const a = unbiasedPassAtK(3, 1, 5);
        const b = unbiasedPassAtK(5, 2, 0);
        const c = unbiasedPassAtK(0, 0, 1);
        return {
          passed: a === null && b === null && c === null,
          expected: 'null, null, null',
          actual: `${String(a)}, ${String(b)}, ${String(c)}`,
        };
      }
    ),
    runCase(
      'LBM-13',
      'leaderboard_monotonicity',
      'unbiasedPassAtK(12, 3, k) is strictly non-decreasing across k = 1..12',
      'Pass@k Monotonicity',
      () => {
        let monotonic = true;
        let prev = -1;
        for (let k = 1; k <= 12; k += 1) {
          const cur = unbiasedPassAtK(12, 3, k);
          if (cur === null || cur + 1e-12 < prev) {
            monotonic = false;
            break;
          }
          prev = cur;
        }
        return {
          passed: monotonic,
          expected: 'pass@1 <= pass@2 <= ... <= pass@12',
          actual: `monotonic=${monotonic}`,
        };
      }
    ),
    runCase(
      'LBM-14',
      'leaderboard_monotonicity',
      'simulateUnbalancedBestAtK reproduces naive Best@5 < Best@3 inversion under adaptive hard-task retries',
      'SheetBench-50 Mechanism',
      () => {
        const sim = simulateUnbalancedBestAtK(120, 0.95, 42);
        const passed =
          sim.inversionDetected &&
          sim.naiveBest5 < sim.naiveBest3 &&
          sim.inversionDeltaPp < 0;
        return {
          passed,
          expected: 'inversionDetected=true, naiveBest5 < naiveBest3',
          actual: `inverted=${sim.inversionDetected}, b3=${sim.naiveBest3}%, b5=${sim.naiveBest5}%, delta=${sim.inversionDeltaPp}pp`,
        };
      }
    ),
    runCase(
      'LBM-15',
      'leaderboard_monotonicity',
      'Matched-Support Best@k and Unbiased pass@k stay strictly monotonic despite 95% retry bias',
      'Matched-Support Fix',
      () => {
        const sim = simulateUnbalancedBestAtK(120, 0.95, 42);
        const passed =
          sim.matchedSupportBest5 >= sim.matchedSupportBest3 &&
          sim.unbiasedPassAt5 >= sim.unbiasedPassAt3;
        return {
          passed,
          expected: 'matchedBest5 >= matchedBest3 and pass@5 >= pass@3',
          actual: `matched ${sim.matchedSupportBest3}%->${sim.matchedSupportBest5}%, unbiased ${sim.unbiasedPassAt3}%->${sim.unbiasedPassAt5}%`,
        };
      }
    ),
    runCase(
      'LBM-16',
      'leaderboard_monotonicity',
      'simulateUnbalancedBestAtK is deterministic for fixed seed and stays monotonic at 0% bias',
      'Simulator Determinism',
      () => {
        const a = simulateUnbalancedBestAtK(100, 0.85, 42);
        const b = simulateUnbalancedBestAtK(100, 0.85, 42);
        const zeroBias = simulateUnbalancedBestAtK(100, 0.0, 42);
        const identical = JSON.stringify(a) === JSON.stringify(b);
        const passed =
          identical &&
          zeroBias.bucketStats.length === 3 &&
          zeroBias.matchedSupportBest5 >= zeroBias.matchedSupportBest3 &&
          zeroBias.unbiasedPassAt5 >= zeroBias.unbiasedPassAt3;
        return {
          passed,
          expected: 'identical seeded runs, 3 buckets, monotonic at bias=0',
          actual: `identical=${identical}, buckets=${zeroBias.bucketStats.length}, zMatched=${zeroBias.matchedSupportBest3}%->${zeroBias.matchedSupportBest5}%`,
        };
      }
    ),
  ];
}

export function runAllEvalCases(): EvalSuiteSummary {
  const start = nowMs();
  const cases: EvalCaseResult[] = [
    ...buildJudgeCases(),
    ...buildTraceCases(),
    ...buildGraderCases(),
    ...buildLeaderboardCases(),
  ];

  const byCategory: Record<EvalCategory, { total: number; passed: number }> = {
    judge_penalty_verdict: { total: 0, passed: 0 },
    crash_grpo_trace: { total: 0, passed: 0 },
    grader_anticheat_qc: { total: 0, passed: 0 },
    leaderboard_monotonicity: { total: 0, passed: 0 },
  };

  let passed = 0;
  for (const c of cases) {
    byCategory[c.category].total += 1;
    if (c.passed) {
      passed += 1;
      byCategory[c.category].passed += 1;
    }
  }

  return {
    total: cases.length,
    passed,
    failed: cases.length - passed,
    durationMs: Number((nowMs() - start).toFixed(2)),
    byCategory,
    cases,
  };
}
