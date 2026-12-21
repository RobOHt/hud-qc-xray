import type {
  LeaderboardAnomaly,
  LeaderboardRow,
  UnbalancedSimResult,
} from '../types';

/**
 * Live rows captured from `https://www.hud.ai/tasksets/c469abac-5e43-4121-856c-04fcf66651e8/leaderboard`
 * on 2026-12-21 (`sheetbench-50-v6`, 50 tasks).
 */
export const SHEETBENCH_50_LIVE_ROWS: LeaderboardRow[] = [
  {
    rank: 1,
    model: 'Claude Opus 5.5',
    provider: 'claude',
    build: 'sheetbench-50-v6',
    average: 63.9,
    bestAt3: 69.3,
    bestAt5: 85.2,
    bestAt10: null,
    passAt1: 54.0,
    avgSteps: 96.4,
    runs: 180,
    totalTasks: 50,
  },
  {
    rank: 2,
    model: 'GPT 6 Astra',
    provider: 'openai',
    build: 'sheetbench-50-v6',
    average: 63.0,
    bestAt3: 64.6,
    bestAt5: null,
    bestAt10: null,
    passAt1: 44.0,
    avgSteps: 69.7,
    runs: 150,
    totalTasks: 50,
  },
  {
    rank: 3,
    model: 'GPT 6.1 Sol',
    provider: 'openai',
    build: 'sheetbench-50-v6',
    average: 55.7,
    bestAt3: 62.4,
    bestAt5: 45.1,
    bestAt10: null,
    passAt1: 40.0,
    avgSteps: 57.2,
    runs: 174,
    totalTasks: 50,
  },
  {
    rank: 4,
    model: 'DeepSeek V4.1 Flash',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 50.0,
    bestAt3: 64.9,
    bestAt5: 78.1,
    bestAt10: null,
    passAt1: 44.0,
    avgSteps: 125.9,
    runs: 189,
    totalTasks: 50,
  },
  {
    rank: 5,
    model: 'Kimi K3',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 48.4,
    bestAt3: 66.4,
    bestAt5: 71.9,
    bestAt10: null,
    passAt1: 54.0,
    avgSteps: 73.1,
    runs: 258,
    totalTasks: 50,
  },
  {
    rank: 6,
    model: 'MiniMax M3.1 Flash',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 46.4,
    bestAt3: 61.8,
    bestAt5: null,
    bestAt10: null,
    passAt1: 46.0,
    avgSteps: 139.7,
    runs: 150,
    totalTasks: 50,
  },
  {
    rank: 7,
    model: 'Muse Spark 1.3',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 43.2,
    bestAt3: null,
    bestAt5: null,
    bestAt10: null,
    passAt1: 16.0,
    avgSteps: 121.9,
    runs: 34,
    totalTasks: 50,
  },
  {
    rank: 8,
    model: 'Gemini 3.8 Flash',
    provider: 'gemini',
    build: 'sheetbench-50-v6',
    average: 42.0,
    bestAt3: 58.7,
    bestAt5: 57.4,
    bestAt10: null,
    passAt1: 46.0,
    avgSteps: 153.7,
    runs: 165,
    totalTasks: 50,
  },
  {
    rank: 9,
    model: 'Grok 4.7',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 31.9,
    bestAt3: 58.6,
    bestAt5: null,
    bestAt10: null,
    passAt1: 44.0,
    avgSteps: 301.5,
    runs: 150,
    totalTasks: 50,
  },
  {
    rank: 10,
    model: 'Hy4 Flash',
    provider: 'openai_compatible',
    build: 'sheetbench-50-v6',
    average: 0.0,
    bestAt3: null,
    bestAt5: null,
    bestAt10: null,
    passAt1: 0.0,
    avgSteps: null,
    runs: 2,
    totalTasks: 50,
  },
];

export function auditLeaderboard(
  rows: LeaderboardRow[],
  minCoverageRatio = 0.8,
): LeaderboardAnomaly[] {
  const anomalies: LeaderboardAnomaly[] = [];

  for (const row of rows) {
    if (
      row.bestAt5 !== null &&
      row.bestAt3 !== null &&
      row.bestAt5 < row.bestAt3
    ) {
      const deltaPp = Number((row.bestAt5 - row.bestAt3).toFixed(1));
      anomalies.push({
        model: row.model,
        type: 'best5_lt_best3',
        severity: 'critical',
        deltaPp,
        summary: `Monotonicity violation: Best@5 (${row.bestAt5.toFixed(1)}%) < Best@3 (${row.bestAt3.toFixed(1)}%) [${deltaPp.toFixed(1)} pp]`,
        detail: `On a fixed task support, Best@5 >= Best@3 is mathematically guaranteed. ${row.model} only has ${row.runs} total runs across ${row.totalTasks} tasks (need >= ${row.totalTasks * 5}), so Best@5 is averaged over a harder retried subset.`,
      });
    }

    if (row.bestAt5 !== null && row.bestAt5 < row.average) {
      const deltaPp = Number((row.bestAt5 - row.average).toFixed(1));
      anomalies.push({
        model: row.model,
        type: 'best5_lt_avg',
        severity: 'critical',
        deltaPp,
        summary: `Impossible Best@5 < Average: Best@5 (${row.bestAt5.toFixed(1)}%) < Avg (${row.average.toFixed(1)}%) [${deltaPp.toFixed(1)} pp]`,
        detail: `The maximum of 5 samples cannot be below the overall mean on identical tasks. ${row.model}'s Best@5 drops ${Math.abs(deltaPp).toFixed(1)} pp below Average due to unbalanced per-task rollout selection.`,
      });
    }

    if (row.totalTasks > 0 && row.runs < row.totalTasks * minCoverageRatio) {
      const coveragePct = ((row.runs / row.totalTasks) * 100).toFixed(1);
      anomalies.push({
        model: row.model,
        type: 'low_coverage',
        severity: 'high',
        deltaPp: null,
        summary: `Under-covered leaderboard entry: ${row.runs}/${row.totalTasks} runs (${coveragePct}% < ${(minCoverageRatio * 100).toFixed(0)}% bar)`,
        detail: `${row.model} is ranked on the public leaderboard despite completing only ${row.runs} runs across a ${row.totalTasks}-task benchmark (${coveragePct}% single-pass coverage).`,
      });
    }

    if (row.bestAt5 !== null && row.runs < row.totalTasks * 5) {
      const maxTasksAt5 = Math.floor(row.runs / 5);
      anomalies.push({
        model: row.model,
        type: 'unbalanced_k',
        severity: 'medium',
        deltaPp: null,
        summary: `Unbalanced Best@5 support: ${row.runs} runs < ${row.totalTasks * 5} needed for full 5x coverage`,
        detail: `With ${row.runs} total runs across ${row.totalTasks} tasks, at most ${maxTasksAt5} tasks (and far fewer if base coverage is 3x) have n >= 5 rollouts. Best@5 is computed on a strict subset, breaking apples-to-apples comparisons.`,
      });
    }
  }

  return anomalies;
}

/**
 * Exact Chen et al. (2021) unbiased Pass@k estimator:
 *   1 - prod_{i=0..k-1} (n - c - i) / (n - i)
 * Returns a probability in [0, 1], or `null` when n < k or k <= 0.
 */
export function unbiasedPassAtK(
  n: number,
  c: number,
  k: number,
): number | null {
  if (n < k || k <= 0 || n <= 0) {
    return null;
  }
  if (c <= 0) {
    return 0.0;
  }
  if (n - c < k) {
    return 1.0;
  }

  let failProb = 1.0;
  for (let i = 0; i < k; i += 1) {
    failProb *= (n - c - i) / (n - i);
  }
  return Math.min(1.0, Math.max(0.0, 1.0 - failProb));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface BucketConfig {
  bucket: string;
  truePassRate: number;
  retryProbability: (bias: number) => number;
}

const BUCKET_CONFIGS: BucketConfig[] = [
  {
    bucket: 'Easy (p=0.85)',
    truePassRate: 0.85,
    retryProbability: (bias) => Math.max(0, 0.45 * (1 - bias)),
  },
  {
    bucket: 'Medium (p=0.45)',
    truePassRate: 0.45,
    retryProbability: (bias) => Math.max(0.05, 0.45 * (1 - 0.65 * bias)),
  },
  {
    bucket: 'Hard (p=0.12)',
    truePassRate: 0.12,
    retryProbability: (bias) => Math.min(0.98, 0.45 + 0.52 * bias),
  },
];

/**
 * Simulates HUD's unbalanced Best@k leaderboard artifact when harder tasks receive
 * extra retry rollouts (`n=5`) while easy tasks stop at `n=3`.
 * Percentage metrics (`naiveAvg`, `naiveBest3`, `naiveBest5`, `matchedSupportBest3`,
 * `matchedSupportBest5`, `unbiasedPassAt3`, `unbiasedPassAt5`) are returned on the
 * `0..100` scale to match `LeaderboardRow` and `inversionDeltaPp`.
 */
export function simulateUnbalancedBestAtK(
  nTasks: number,
  retryHardBias: number,
  seed = 42,
): UnbalancedSimResult {
  const safeTasks = Math.max(3, Math.floor(nTasks));
  const clampedBias = Math.min(1, Math.max(0, retryHardBias));
  const rand = mulberry32(seed);

  interface SimTask {
    bucketIndex: number;
    rollouts: number[];
  }

  const tasks: SimTask[] = [];
  const bucketTaskCounts = [0, 0, 0];
  const bucketRolloutSums = [0, 0, 0];

  for (let i = 0; i < safeTasks; i += 1) {
    const bucketIndex = i % BUCKET_CONFIGS.length;
    const cfg = BUCKET_CONFIGS[bucketIndex];
    const baseRollouts = 3;
    const getsRetry = rand() < cfg.retryProbability(clampedBias);
    const n = getsRetry ? 5 : baseRollouts;

    const rollouts: number[] = [];
    for (let r = 0; r < n; r += 1) {
      rollouts.push(rand() < cfg.truePassRate ? 1 : 0);
    }

    tasks.push({ bucketIndex, rollouts });
    bucketTaskCounts[bucketIndex] += 1;
    bucketRolloutSums[bucketIndex] += n;
  }

  // Ensure at least one task has n=5 when safeTasks >= 3 so matched support is well-defined
  const hasAnyN5 = tasks.some((t) => t.rollouts.length >= 5);
  if (!hasAnyN5 && tasks.length > 0) {
    const hardIdx = tasks.findIndex((t) => t.bucketIndex === 2);
    const target = tasks[hardIdx >= 0 ? hardIdx : 0];
    const cfg = BUCKET_CONFIGS[target.bucketIndex];
    for (let extra = 0; extra < 2; extra += 1) {
      target.rollouts.push(rand() < cfg.truePassRate ? 1 : 0);
    }
    bucketRolloutSums[target.bucketIndex] += 2;
  }

  let totalRolloutCount = 0;
  let totalRolloutSum = 0;

  const tasksWithN3List = tasks.filter((t) => t.rollouts.length >= 3);
  const tasksWithN5List = tasks.filter((t) => t.rollouts.length >= 5);

  for (const t of tasks) {
    for (const r of t.rollouts) {
      totalRolloutSum += r;
      totalRolloutCount += 1;
    }
  }

  const meanPct = (values: number[]): number =>
    values.length > 0
      ? Number(
          ((values.reduce((acc, v) => acc + v, 0) / values.length) * 100).toFixed(2),
        )
      : 0;

  const naiveAvg =
    totalRolloutCount > 0
      ? Number(((totalRolloutSum / totalRolloutCount) * 100).toFixed(2))
      : 0;

  const naiveBest3 = meanPct(
    tasksWithN3List.map((t) => Math.max(t.rollouts[0], t.rollouts[1], t.rollouts[2])),
  );

  const naiveBest5 = meanPct(
    tasksWithN5List.map((t) => Math.max(...t.rollouts.slice(0, 5))),
  );

  const matchedSupportBest3 = meanPct(
    tasksWithN5List.map((t) => Math.max(t.rollouts[0], t.rollouts[1], t.rollouts[2])),
  );

  const matchedSupportBest5 = meanPct(
    tasksWithN5List.map((t) => Math.max(...t.rollouts.slice(0, 5))),
  );

  const unbiasedPassAt3 = meanPct(
    tasksWithN5List.map((t) => {
      const c = t.rollouts.reduce((acc, v) => acc + v, 0);
      return unbiasedPassAtK(t.rollouts.length, c, 3) ?? 0;
    }),
  );

  const unbiasedPassAt5 = meanPct(
    tasksWithN5List.map((t) => {
      const c = t.rollouts.reduce((acc, v) => acc + v, 0);
      return unbiasedPassAtK(t.rollouts.length, c, 5) ?? 0;
    }),
  );

  const inversionDeltaPp = Number((naiveBest5 - naiveBest3).toFixed(2));
  const inversionDetected = naiveBest5 < naiveBest3;

  const bucketStats = BUCKET_CONFIGS.map((cfg, idx) => ({
    bucket: cfg.bucket,
    taskCount: bucketTaskCounts[idx],
    meanRollouts:
      bucketTaskCounts[idx] > 0
        ? Number((bucketRolloutSums[idx] / bucketTaskCounts[idx]).toFixed(2))
        : 0,
    truePassRate: cfg.truePassRate,
  }));

  return {
    nTasks: safeTasks,
    retryHardBias: clampedBias,
    naiveAvg,
    naiveBest3,
    naiveBest5,
    matchedSupportBest3,
    matchedSupportBest5,
    unbiasedPassAt3,
    unbiasedPassAt5,
    tasksWithN3: tasksWithN3List.length,
    tasksWithN5: tasksWithN5List.length,
    inversionDetected,
    inversionDeltaPp,
    bucketStats,
  };
}
