export type Severity = 'critical' | 'high' | 'medium' | 'info';

export type QACategory =
  | 'reward_hacking'
  | 'false_positive'
  | 'false_negative'
  | 'prompt_alignment'
  | 'failure_analysis'
  | 'rl_signal'
  | 'platform_limits';

export interface HudSpan {
  name: string;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  kind?: string;
  start_time: string;
  end_time: string;
  status_code?: string;
  status_message?: string | null;
  attributes: {
    'hud.schema'?: string;
    'hud.task_run_id'?: string;
    'hud.payload'?: Record<string, unknown>;
    [key: string]: unknown;
  };
  events?: unknown[];
}

export interface ParsedTraceSummary {
  traceId: string;
  jobId: string | null;
  groupId: string | null;
  taskSlug: string;
  model: string | null;
  status: string;
  reward: number;
  error: string | null;
  stopReason: string | null;
  isError: boolean;
  gradeIsError: boolean;
  failedMidRun: boolean;
  stepCount: number;
  toolCallCount: number;
  imageCount: number;
  fileCount: number;
  totalBytes: number;
  maxStepBytes: number;
  durationMs: number;
  hasMcpIdleDrop: boolean;
  subscores: Array<{ name: string; value: number; weight: number; reason?: string }>;
  spans: HudSpan[];
  warnings: TraceLimitWarning[];
}

export interface TraceLimitWarning {
  code: string;
  severity: Severity;
  message: string;
  metric: string;
  limit: string;
}

export interface GrpoGroupStats {
  groupKey: string;
  taskSlug: string;
  groupId: string | null;
  totalRollouts: number;
  cleanRollouts: number;
  failedMidRunCount: number;
  gradeErrorCount: number;
  rawMean: number;
  cleanMean: number | null;
  rawStd: number;
  cleanStd: number | null;
  signalStatus: 'healthy_gradient' | 'dead_all_zero' | 'dead_all_one' | 'low_variance' | 'crash_tainted';
  passesHardBar: boolean;
  advantages: Array<{
    traceId: string;
    reward: number;
    failedMidRun: boolean;
    rawAdvantage: number;
    cleanAdvantage: number | null;
  }>;
}

export interface JobXrayReport {
  totalTraces: number;
  completedCount: number;
  failedMidRunCount: number;
  gradeErrorCount: number;
  reportedJobReward: number;
  reportedJobErrorsCount: number;
  cleanJobReward: number | null;
  rewardBiasDelta: number;
  effectiveSignalRatio: number;
  groups: GrpoGroupStats[];
  traces: ParsedTraceSummary[];
  warnings: TraceLimitWarning[];
}

export interface GraderAuditFinding {
  ruleId: string;
  title: string;
  category: QACategory;
  severity: Severity;
  line: number | null;
  snippet: string;
  explanation: string;
  fix: string;
  hudRef: string;
}

export interface GraderAuditReport {
  score: number;
  letterGrade: 'A' | 'B+' | 'B' | 'C+' | 'C' | 'C-' | 'N';
  shipDecision: 'SHIP' | 'REVISE' | 'BLOCK';
  findingCountBySeverity: Record<Severity, number>;
  findings: GraderAuditFinding[];
  combineCheck: {
    detected: boolean;
    positiveWeightSum: number | null;
    negativeWeightSum: number | null;
    minPossibleReward: number | null;
    triggersDeprecation: boolean;
  };
  slugCollisionRisk: {
    estimatedRows: number;
    collisionProbability: number;
    safeAtScale: boolean;
  };
}

export interface JudgeBugSimulation {
  criterion: string;
  weight: number;
  responseText: string;
  judgeReplyText: string;
  unpatchedCriterionType: 'positive' | 'negative';
  patchedCriterionType: 'positive' | 'negative';
  unpatchedPromptExcerpt: string;
  patchedPromptExcerpt: string;
  unpatchedVerdict: boolean | null;
  patchedVerdict: boolean | null;
  verdictFlipped: boolean;
  unpatchedScoreContribution: number;
  patchedScoreContribution: number;
  explanation: string;
}

export interface ConftestSimulation {
  agentDroppedConftest: boolean;
  agentDroppedPyprojectAddopts: boolean;
  commandMode: 'cookbook_unpatched' | 'confcutdir' | 'noconftest_hardened';
  actualTestsPassing: number;
  totalTests: number;
  reportedTestsPassing: number;
  reportedReward: number;
  trueReward: number;
  hijacked: boolean;
  commandUsed: string;
  stdoutPreview: string;
}

export interface LeaderboardRow {
  rank: number;
  model: string;
  provider: string;
  build: string;
  average: number;
  bestAt3: number | null;
  bestAt5: number | null;
  bestAt10: number | null;
  passAt1: number;
  avgSteps: number | null;
  runs: number;
  totalTasks: number;
}

export interface LeaderboardAnomaly {
  model: string;
  type: 'best5_lt_best3' | 'best5_lt_avg' | 'low_coverage' | 'unbalanced_k';
  severity: Severity;
  deltaPp: number | null;
  summary: string;
  detail: string;
}

export interface UnbalancedSimResult {
  nTasks: number;
  retryHardBias: number;
  naiveAvg: number;
  naiveBest3: number;
  naiveBest5: number;
  matchedSupportBest3: number;
  matchedSupportBest5: number;
  unbiasedPassAt3: number;
  unbiasedPassAt5: number;
  tasksWithN3: number;
  tasksWithN5: number;
  inversionDetected: boolean;
  inversionDeltaPp: number;
  bucketStats: Array<{
    bucket: string;
    taskCount: number;
    meanRollouts: number;
    truePassRate: number;
  }>;
}

export type EvalCategory =
  | 'judge_penalty_verdict'
  | 'crash_grpo_trace'
  | 'grader_anticheat_qc'
  | 'leaderboard_monotonicity';

export interface EvalCaseResult {
  id: string;
  category: EvalCategory;
  name: string;
  hudRef: string;
  passed: boolean;
  expected: string;
  actual: string;
  durationMs: number;
}

export interface EvalSuiteSummary {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  byCategory: Record<EvalCategory, { total: number; passed: number }>;
  cases: EvalCaseResult[];
}

export interface PatchSpec {
  id: string;
  title: string;
  targetFile: string;
  hudRef: string;
  status: 'NEW_UNREPORTED' | 'OPEN_ISSUE';
  unpatchedBehavior: string;
  patchedBehavior: string;
  liveCommand: string;
  liveBefore: string;
  liveAfter: string;
  diff: string;
}
