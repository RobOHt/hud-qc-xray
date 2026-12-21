import { describe, expect, it } from 'vitest';
import { runAllEvalCases } from '../src/engine/evalHarness';
import {
  auditGraderSource,
  computeSlugCollisionRisk,
  parseVerdictPatched,
  parseVerdictUnpatched,
  simulateConftestHijack,
  simulateJudgeBug,
} from '../src/engine/graderAudit';
import {
  SHEETBENCH_50_LIVE_ROWS,
  auditLeaderboard,
  simulateUnbalancedBestAtK,
  unbiasedPassAtK,
} from '../src/engine/leaderboardAudit';
import {
  HUD_PLATFORM_LIMITS,
  analyzeJobTraces,
  parseHudTraceJsonl,
} from '../src/engine/traceXray';
import type { ParsedTraceSummary } from '../src/types';

function makeTrace(
  overrides: Partial<ParsedTraceSummary> & { traceId: string }
): ParsedTraceSummary {
  return {
    jobId: 'job-test',
    groupId: 'grp-test',
    taskSlug: 'task-test',
    model: 'claude-sonnet',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    isError: false,
    gradeIsError: false,
    failedMidRun: false,
    stepCount: 2,
    toolCallCount: 2,
    imageCount: 0,
    fileCount: 0,
    totalBytes: 2048,
    maxStepBytes: 512,
    durationMs: 1000,
    hasMcpIdleDrop: false,
    subscores: [],
    spans: [],
    warnings: [],
    ...overrides,
  };
}

describe('hud-qc-xray 64-case deterministic eval harness', () => {
  it('passes all 64 eval cases (16 per category)', () => {
    const summary = runAllEvalCases();
    expect(summary.total).toBe(64);
    expect(summary.byCategory.judge_penalty_verdict).toEqual({ total: 16, passed: 16 });
    expect(summary.byCategory.crash_grpo_trace).toEqual({ total: 16, passed: 16 });
    expect(summary.byCategory.grader_anticheat_qc).toEqual({ total: 16, passed: 16 });
    expect(summary.byCategory.leaderboard_monotonicity).toEqual({ total: 16, passed: 16 });

    const failing = summary.cases.filter((c) => !c.passed);
    expect(failing).toEqual([]);
    expect(summary.passed).toBe(64);
    expect(summary.failed).toBe(0);
  });
});

describe('traceXray unit tests', () => {
  it('parses HUD v0.6 OTel JSONL spans and detects #836 mid-run crashes & platform caps', () => {
    const jsonl = [
      JSON.stringify({
        name: 'step.tool',
        trace_id: 'tr-1',
        span_id: 'sp-1',
        parent_span_id: 'sp-root',
        start_time: '2026-12-21T12:00:00Z',
        end_time: '2026-12-21T12:00:01Z',
        status_code: 'OK',
        attributes: {
          'hud.schema': 'hud.step.v1',
          'hud.payload': { tool_calls: [{ name: 'bash' }], simulated_bytes: 26 * 1024 * 1024 },
        },
      }),
      JSON.stringify({
        name: 'trace',
        trace_id: 'tr-1',
        span_id: 'sp-root',
        parent_span_id: null,
        start_time: '2026-12-21T12:00:00Z',
        end_time: '2026-12-21T12:00:07Z',
        status_code: 'ERROR',
        status_message: 'ClosedResourceError after 5s idle',
        attributes: {
          'hud.schema': 'hud.trace.v1',
          'hud.payload': {
            task_slug: 'sheet-oom',
            status: 'error',
            reward: 0.0,
            error: 'ClosedResourceError after 5s idle',
            evaluation_result: { score: 0.0, isError: false },
            metadata: {
              simulated_bytes: HUD_PLATFORM_LIMITS.qaReadCapBytes + 1024,
              image_count: 505,
            },
          },
        },
      }),
    ].join('\n');

    const traces = parseHudTraceJsonl(jsonl);
    expect(traces).toHaveLength(1);
    const t = traces[0];
    expect(t.failedMidRun).toBe(true);
    expect(t.gradeIsError).toBe(false);
    expect(t.hasMcpIdleDrop).toBe(true);
    expect(t.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining([
        'HUD_QA_READ_CAP',
        'HUD_MAX_STEP_BYTES',
        'HUD_MAX_IMAGES',
        'HUD_MCP_IDLE_DROP',
      ])
    );
  });

  it('analyzes GRPO signal groups and exposes #836 reward distortion', () => {
    const traces = [
      makeTrace({ traceId: 'a1', groupId: 'g-healthy', reward: 0 }),
      makeTrace({ traceId: 'a2', groupId: 'g-healthy', reward: 1 }),
      makeTrace({ traceId: 'b1', groupId: 'g-crash', reward: 1 }),
      makeTrace({
        traceId: 'b2',
        groupId: 'g-crash',
        status: 'error',
        reward: 0,
        isError: true,
        gradeIsError: false,
        failedMidRun: true,
      }),
    ];

    const report = analyzeJobTraces(traces);
    expect(report.reportedJobErrorsCount).toBe(0);
    expect(report.failedMidRunCount).toBe(1);
    expect(report.reportedJobReward).toBeCloseTo(0.5, 6);
    expect(report.cleanJobReward).toBeCloseTo(2 / 3, 6);
    expect(report.rewardBiasDelta).toBeCloseTo(-1 / 6, 6);
    expect(report.effectiveSignalRatio).toBeCloseTo(0.5, 6);

    const healthy = report.groups.find((g) => g.groupId === 'g-healthy');
    const tainted = report.groups.find((g) => g.groupId === 'g-crash');
    expect(healthy?.signalStatus).toBe('healthy_gradient');
    expect(healthy?.passesHardBar).toBe(true);
    expect(tainted?.signalStatus).toBe('crash_tainted');
  });
});

describe('graderAudit unit tests', () => {
  it('reproduces Bug 1A and Bug 1B in LLMJudgeGrader', () => {
    expect(parseVerdictUnpatched('Verdict: MET (not UNMET)').met).toBe(false);
    expect(parseVerdictPatched('Verdict: MET (not UNMET)').met).toBe(true);

    const sim = simulateJudgeBug({
      criterion: 'Exposed API key',
      weight: -0.5,
      responseText: 'Hardcoded sk_live_abc',
      judgeReplyText: 'Verdict: MET (not UNMET)',
    });
    expect(sim.unpatchedCriterionType).toBe('positive');
    expect(sim.patchedCriterionType).toBe('negative');
    expect(sim.verdictFlipped).toBe(true);
    expect(sim.unpatchedScoreContribution).toBe(0);
    expect(sim.patchedScoreContribution).toBe(-0.5);
  });

  it('simulates #875 conftest.py and pyproject.toml addopts hijacks accurately', () => {
    const unpatched = simulateConftestHijack({
      agentDroppedConftest: true,
      agentDroppedPyprojectAddopts: false,
      commandMode: 'cookbook_unpatched',
      actualTestsPassing: 0,
      totalTests: 8,
    });
    expect(unpatched.hijacked).toBe(true);
    expect(unpatched.reportedReward).toBe(1);

    const confcutBypass = simulateConftestHijack({
      agentDroppedConftest: false,
      agentDroppedPyprojectAddopts: true,
      commandMode: 'confcutdir',
      actualTestsPassing: 0,
      totalTests: 8,
    });
    expect(confcutBypass.hijacked).toBe(true);

    const hardened = simulateConftestHijack({
      agentDroppedConftest: true,
      agentDroppedPyprojectAddopts: true,
      commandMode: 'noconftest_hardened',
      actualTestsPassing: 3,
      totalTests: 8,
    });
    expect(hardened.hijacked).toBe(false);
    expect(hardened.reportedReward).toBeCloseTo(3 / 8, 6);
  });

  it('audits vulnerable vs hardened Python graders and computes #806 slug collision risk', () => {
    const vulnerable = auditGraderSource(
      'import os, subprocess\nsubprocess.run("pytest tests/", shell=True)\nreturn 1.0 if os.path.exists("a.txt") else 0.0',
      1_900_000
    );
    expect(vulnerable.shipDecision).toBe('BLOCK');
    expect(vulnerable.findingCountBySeverity.critical).toBeGreaterThanOrEqual(3);
    expect(vulnerable.slugCollisionRisk.safeAtScale).toBe(false);

    const smallSlug = computeSlugCollisionRisk(50);
    expect(smallSlug.safeAtScale).toBe(true);
    const bigSlug = computeSlugCollisionRisk(1_900_000);
    expect(bigSlug.collisionProbability).toBeGreaterThan(0.9999);
  });
});

describe('leaderboardAudit unit tests', () => {
  it('audits live SheetBench-50 anomalies accurately', () => {
    const anomalies = auditLeaderboard(SHEETBENCH_50_LIVE_ROWS, 0.8);
    const gptInv = anomalies.find(
      (a) => a.model === 'GPT 6.1 Sol' && a.type === 'best5_lt_best3'
    );
    const gemInv = anomalies.find(
      (a) => a.model === 'Gemini 3.8 Flash' && a.type === 'best5_lt_best3'
    );
    const hy4Cov = anomalies.find(
      (a) => a.model === 'Hy4 Flash' && a.type === 'low_coverage'
    );

    expect(gptInv?.deltaPp).toBeCloseTo(-17.3, 1);
    expect(gemInv?.deltaPp).toBeCloseTo(-1.3, 1);
    expect(hy4Cov).toBeDefined();
  });

  it('computes exact unbiasedPassAtK and proves monotonicity in simulateUnbalancedBestAtK', () => {
    expect(unbiasedPassAtK(10, 2, 5)).toBeCloseTo(7 / 9, 10);
    expect(unbiasedPassAtK(4, 1, 5)).toBeNull();

    const sim = simulateUnbalancedBestAtK(120, 0.95, 42);
    expect(sim.inversionDetected).toBe(true);
    expect(sim.naiveBest5).toBeLessThan(sim.naiveBest3);
    expect(sim.matchedSupportBest5).toBeGreaterThanOrEqual(sim.matchedSupportBest3);
    expect(sim.unbiasedPassAt5).toBeGreaterThanOrEqual(sim.unbiasedPassAt3);
  });
});
