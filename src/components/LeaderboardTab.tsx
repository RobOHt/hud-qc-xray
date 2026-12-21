import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Scale,
  Sliders,
  TrendingDown,
} from 'lucide-react';
import {
  SHEETBENCH_50_LIVE_ROWS,
  auditLeaderboard,
  simulateUnbalancedBestAtK,
  unbiasedPassAtK,
} from '../engine/leaderboardAudit';
import type { LeaderboardAnomaly } from '../types';

function pct(val: number | null, digits = 1): string {
  if (val === null || Number.isNaN(val)) return '—';
  return `${val.toFixed(digits)}%`;
}

function ratioPct(val: number | null, digits = 1): string {
  if (val === null || Number.isNaN(val)) return 'N/A';
  return `${(val * 100).toFixed(digits)}%`;
}

export function LeaderboardTab() {
  const [minCoveragePct, setMinCoveragePct] = useState<number>(80);
  const [retryHardBiasPct, setRetryHardBiasPct] = useState<number>(85);
  const [nTasks, setNTasks] = useState<number>(100);
  const [seed, setSeed] = useState<number>(42);

  // Interactive exact unbiased pass@k calculator
  const [calcN, setCalcN] = useState<number>(10);
  const [calcC, setCalcC] = useState<number>(3);
  const [calcK, setCalcK] = useState<number>(5);

  const anomalies = useMemo(
    () => auditLeaderboard(SHEETBENCH_50_LIVE_ROWS, minCoveragePct / 100),
    [minCoveragePct]
  );

  const anomalyByModel = useMemo(() => {
    const map = new Map<string, LeaderboardAnomaly[]>();
    for (const a of anomalies) {
      const list = map.get(a.model) ?? [];
      list.push(a);
      map.set(a.model, list);
    }
    return map;
  }, [anomalies]);

  const sim = useMemo(
    () => simulateUnbalancedBestAtK(nTasks, retryHardBiasPct / 100, seed),
    [nTasks, retryHardBiasPct, seed]
  );

  const calcPassAtK = useMemo(() => unbiasedPassAtK(calcN, calcC, calcK), [calcN, calcC, calcK]);

  const inversionCount = anomalies.filter(
    (a) => a.type === 'best5_lt_best3' || a.type === 'best5_lt_avg'
  ).length;
  const lowCoverageCount = anomalies.filter((a) => a.type === 'low_coverage').length;
  const worstInversion = anomalies.reduce<LeaderboardAnomaly | null>((acc, cur) => {
    if (cur.deltaPp === null) return acc;
    if (!acc || acc.deltaPp === null || cur.deltaPp < acc.deltaPp) return cur;
    return acc;
  }, null);

  return (
    <div>
      {/* Live SheetBench-50 Audit Callout */}
      <div className="callout err" style={{ marginBottom: 16 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, marginBottom: 4 }}>
              <TrendingDown size={16} />
              Live Monotonicity Violation on HUD SheetBench-50 Leaderboard (captured 2026-12-21)
            </div>
            <div>
              On{' '}
              <a
                href="https://hud.ai/tasksets/c469abac-5e43-4121-856c-04fcf66651e8/leaderboard"
                target="_blank"
                rel="noreferrer"
                style={{ fontWeight: 600 }}
              >
                hud.ai/tasksets/c469abac-5e43-4121-856c-04fcf66651e8/leaderboard{' '}
                <ExternalLink size={11} style={{ verticalAlign: 'middle' }} />
              </a>
              , <strong>GPT 6.1 Sol</strong> reports <code className="mono">Avg 55.7%</code>,{' '}
              <code className="mono">Best@3 62.4%</code>, and{' '}
              <code className="mono">Best@5 45.1%</code> (<strong>-17.3 pp</strong> vs Best@3 and{' '}
              <strong>-10.6 pp</strong> below Avg) — mathematically impossible on identical task
              support because <code className="mono">max(r1..r5) &ge; max(r1..r3)</code>.{' '}
              <strong>Gemini 3.8 Flash</strong> also inverts (<code className="mono">58.7% &rarr; 57.4%</code>,{' '}
              <strong>-1.3 pp</strong>), while <strong>Hy4 Flash</strong> ranks with only{' '}
              <code className="mono">2/50</code> tasks (4% coverage).
            </div>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="evidence-strip">
        <div className="stat-card accent">
          <div className="stat-label">Audited SheetBench-50 Models</div>
          <div className="stat-val">{SHEETBENCH_50_LIVE_ROWS.length}</div>
          <div className="stat-meta">50-task benchmark snapshot</div>
        </div>
        <div className={`stat-card ${inversionCount > 0 ? 'err' : 'ok'}`}>
          <div className="stat-label">Monotonicity Violations</div>
          <div className="stat-val">{inversionCount}</div>
          <div className="stat-meta">Best@5 &lt; Best@3 or Best@5 &lt; Avg</div>
        </div>
        <div className={`stat-card ${lowCoverageCount > 0 ? 'warn' : 'ok'}`}>
          <div className="stat-label">Low-Coverage Entries</div>
          <div className="stat-val">{lowCoverageCount}</div>
          <div className="stat-meta">Below {minCoveragePct}% task coverage threshold</div>
        </div>
        <div className="stat-card err">
          <div className="stat-label">Worst Best@5 Inversion</div>
          <div className="stat-val">
            {worstInversion?.deltaPp !== null && worstInversion?.deltaPp !== undefined
              ? `${worstInversion.deltaPp.toFixed(1)} pp`
              : '0.0 pp'}
          </div>
          <div className="stat-meta">{worstInversion?.model ?? 'None'}</div>
        </div>
      </div>

      {/* Live SheetBench-50 Table + Coverage Slider */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <Scale size={16} />
            SheetBench-50 Live Leaderboard Audit ({anomalies.length} findings)
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label className="field-label" htmlFor="coverage-threshold-slider" style={{ margin: 0 }}>
              Min Coverage Threshold: <span className="mono">{minCoveragePct}%</span>
            </label>
            <input
              id="coverage-threshold-slider"
              type="range"
              min={20}
              max={100}
              step={5}
              value={minCoveragePct}
              onChange={(e) => setMinCoveragePct(Number(e.target.value))}
              style={{ width: 150 }}
            />
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Model / Provider</th>
                <th>Avg</th>
                <th>Best@3</th>
                <th>Best@5</th>
                <th>Best@10</th>
                <th>Pass@1</th>
                <th>Avg Steps</th>
                <th>Runs / Coverage</th>
                <th>Audit Flags</th>
              </tr>
            </thead>
            <tbody>
              {SHEETBENCH_50_LIVE_ROWS.map((row) => {
                const rowAnomalies = anomalyByModel.get(row.model) ?? [];
                const hasInversion = rowAnomalies.some(
                  (a) => a.type === 'best5_lt_best3' || a.type === 'best5_lt_avg'
                );
                const hasLowCov = rowAnomalies.some((a) => a.type === 'low_coverage');
                const coverage = row.totalTasks > 0 ? row.runs / row.totalTasks : 0;
                const b5Delta =
                  row.bestAt5 !== null && row.bestAt3 !== null ? row.bestAt5 - row.bestAt3 : null;

                return (
                  <tr
                    key={`${row.rank}-${row.model}`}
                    className={hasInversion ? 'row-highlight' : hasLowCov ? 'row-warn' : ''}
                  >
                    <td className="mono">{row.rank}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{row.model}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                        {row.provider} · <span className="mono">{row.build}</span>
                      </div>
                    </td>
                    <td className="mono">{pct(row.average)}</td>
                    <td className="mono">{pct(row.bestAt3)}</td>
                    <td className="mono">
                      <span style={{ fontWeight: hasInversion ? 700 : 400 }}>
                        {pct(row.bestAt5)}
                      </span>
                      {b5Delta !== null && b5Delta < -0.05 && (
                        <div>
                          <span className="badge critical">{b5Delta.toFixed(1)} pp</span>
                        </div>
                      )}
                    </td>
                    <td className="mono">{pct(row.bestAt10)}</td>
                    <td className="mono">{pct(row.passAt1)}</td>
                    <td className="mono">{row.avgSteps !== null ? row.avgSteps.toFixed(1) : '—'}</td>
                    <td style={{ minWidth: 130 }}>
                      <div className="mono" style={{ fontSize: 11.5, marginBottom: 4 }}>
                        {row.runs >= row.totalTasks
                          ? `${row.runs} runs (${(row.runs / row.totalTasks).toFixed(1)}x / ${row.totalTasks})`
                          : `${row.runs} runs (${(coverage * 100).toFixed(0)}% of ${row.totalTasks})`}
                      </div>
                      <div className="bar-track">
                        <div
                          className={`bar-fill ${
                            coverage < minCoveragePct / 100 ? 'warn' : 'ok'
                          }`}
                          style={{ width: `${Math.min(coverage * 100, 100)}%` }}
                        />
                      </div>
                    </td>
                    <td>
                      {rowAnomalies.length === 0 ? (
                        <span className="badge ok">
                          <CheckCircle2 size={11} /> CLEAN
                        </span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {rowAnomalies.map((a, idx) => (
                            <span key={`${a.type}-${idx}`} className={`badge ${a.severity}`}>
                              {a.summary}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Anomaly Details List */}
        {anomalies.length > 0 && (
          <div className="panel-body" style={{ borderTop: '1px solid var(--border)' }}>
            <div className="field-label" style={{ marginBottom: 8 }}>
              Audit Evidence Details ({anomalies.length})
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {anomalies.map((a, idx) => (
                <div
                  key={`${a.model}-${a.type}-${idx}`}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 11px',
                    background: a.severity === 'critical' ? 'var(--err-soft)' : '#fbfcfd',
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
                    <span className={`badge ${a.severity}`}>{a.severity.toUpperCase()}</span>
                    <strong>{a.model}</strong>
                    <span className="badge neutral">{a.type}</span>
                    {a.deltaPp !== null && (
                      <span className="badge critical">{a.deltaPp.toFixed(1)} pp</span>
                    )}
                  </div>
                  <div style={{ color: 'var(--ink-secondary)' }}>{a.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Interactive Adaptive Retry Bias Simulator */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <Sliders size={16} />
            Adaptive Retry Bias Simulator — Why Unbalanced Best@k Inverts &amp; How to Fix It
          </h2>
          <span className={`badge ${sim.inversionDetected ? 'critical' : 'ok'}`}>
            {sim.inversionDetected
              ? `NAIVE INVERSION: ${sim.inversionDeltaPp.toFixed(1)} pp`
              : 'NO INVERSION AT THIS BIAS'}
          </span>
        </div>
        <div className="panel-body">
          <div className="grid-3" style={{ marginBottom: 16 }}>
            <div className="field-group" style={{ marginBottom: 0 }}>
              <label className="field-label" htmlFor="retry-bias-slider">
                Adaptive Hard-Task Retry Bias: <span className="mono">{retryHardBiasPct}%</span>
              </label>
              <input
                id="retry-bias-slider"
                type="range"
                min={0}
                max={100}
                step={5}
                value={retryHardBiasPct}
                onChange={(e) => setRetryHardBiasPct(Number(e.target.value))}
              />
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Higher bias assigns n&ge;5 retries selectively to failed/hard tasks.
              </span>
            </div>

            <div className="field-group" style={{ marginBottom: 0 }}>
              <label className="field-label" htmlFor="sim-tasks-slider">
                Benchmark Task Count: <span className="mono">{nTasks}</span>
              </label>
              <input
                id="sim-tasks-slider"
                type="range"
                min={50}
                max={200}
                step={10}
                value={nTasks}
                onChange={(e) => setNTasks(Number(e.target.value))}
              />
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Tasks with n&ge;3: <strong className="mono">{sim.tasksWithN3}</strong> · n&ge;5:{' '}
                <strong className="mono">{sim.tasksWithN5}</strong>
              </span>
            </div>

            <div className="field-group" style={{ marginBottom: 0 }}>
              <div className="field-label">Deterministic Seed</div>
              <div className="btn-row">
                {[42, 7, 1337, 2026].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`btn ${seed === s ? 'active-chip' : ''}`}
                    onClick={() => setSeed(s)}
                  >
                    seed={s}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                Pure PRNG — reproducible across runs.
              </span>
            </div>
          </div>

          {/* 3 Estimator Comparison Cards */}
          <div className="grid-3" style={{ marginBottom: 16 }}>
            {/* 1. Naive Subset Best@k */}
            <div
              style={{
                border: `1px solid ${sim.inversionDetected ? 'var(--err-border)' : 'var(--border)'}`,
                background: sim.inversionDetected ? 'var(--err-soft)' : '#fbfcfd',
                borderRadius: 8,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <strong style={{ fontSize: 13 }}>1. Naive Subset Best@k (Buggy)</strong>
                {sim.inversionDetected && (
                  <span className="badge critical">
                    <AlertTriangle size={11} /> INVERTS
                  </span>
                )}
              </div>
              {[
                { label: 'Avg (all tasks)', val: sim.naiveAvg, tone: 'accent' as const },
                {
                  label: `Best@3 (n>=3: ${sim.tasksWithN3})`,
                  val: sim.naiveBest3,
                  tone: 'warn' as const,
                },
                {
                  label: `Best@5 (n>=5: ${sim.tasksWithN5})`,
                  val: sim.naiveBest5,
                  tone: sim.inversionDetected ? ('err' as const) : ('ok' as const),
                },
              ].map((item) => (
                <div key={item.label} style={{ marginBottom: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      marginBottom: 3,
                    }}
                  >
                    <span>{item.label}</span>
                    <strong className="mono">{pct(item.val)}</strong>
                  </div>
                  <div className="bar-track">
                    <div
                      className={`bar-fill ${item.tone}`}
                      style={{ width: `${Math.min(item.val, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
              <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', marginTop: 6 }}>
                Delta (Best@5 &minus; Best@3):{' '}
                <strong className="mono">
                  {sim.inversionDeltaPp >= 0 ? '+' : ''}
                  {sim.inversionDeltaPp.toFixed(1)} pp
                </strong>
              </div>
            </div>

            {/* 2. Matched-Support Best@k */}
            <div
              style={{
                border: '1px solid var(--ok-border)',
                background: 'var(--ok-soft)',
                borderRadius: 8,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <strong style={{ fontSize: 13 }}>2. Matched-Support Best@k</strong>
                <span className="badge ok">MONOTONIC</span>
              </div>
              {[
                {
                  label: `Matched Best@3 (same ${sim.tasksWithN5} tasks)`,
                  val: sim.matchedSupportBest3,
                },
                {
                  label: `Matched Best@5 (same ${sim.tasksWithN5} tasks)`,
                  val: sim.matchedSupportBest5,
                },
              ].map((item) => (
                <div key={item.label} style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      marginBottom: 3,
                    }}
                  >
                    <span>{item.label}</span>
                    <strong className="mono">{pct(item.val)}</strong>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill ok"
                      style={{ width: `${Math.min(item.val, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
              <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', marginTop: 6 }}>
                Conditioning on identical task support guarantees{' '}
                <code className="mono">Best@5 &ge; Best@3</code> (+
                {(sim.matchedSupportBest5 - sim.matchedSupportBest3).toFixed(1)} pp).
              </div>
            </div>

            {/* 3. Unbiased Hypergeometric pass@k */}
            <div
              style={{
                border: '1px solid var(--accent-border)',
                background: 'var(--accent-soft)',
                borderRadius: 8,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <strong style={{ fontSize: 13 }}>3. Unbiased Hypergeometric pass@k</strong>
                <span className="badge accent">CHEN ET AL.</span>
              </div>
              {[
                { label: 'Unbiased pass@3 (n>=5 support)', val: sim.unbiasedPassAt3 },
                { label: 'Unbiased pass@5 (n>=5 support)', val: sim.unbiasedPassAt5 },
              ].map((item) => (
                <div key={item.label} style={{ marginBottom: 10 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      marginBottom: 3,
                    }}
                  >
                    <span>{item.label}</span>
                    <strong className="mono">{pct(item.val)}</strong>
                  </div>
                  <div className="bar-track">
                    <div
                      className="bar-fill accent"
                      style={{ width: `${Math.min(item.val, 100)}%` }}
                    />
                  </div>
                </div>
              ))}
              <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', marginTop: 6 }}>
                <code className="mono">1 - C(n-c, k) / C(n, k)</code> is strictly non-decreasing in{' '}
                <code className="mono">k</code> (+
                {(sim.unbiasedPassAt5 - sim.unbiasedPassAt3).toFixed(1)} pp).
              </div>
            </div>
          </div>

          {/* Difficulty Bucket Breakdown + Exact Calculator */}
          <div className="grid-2">
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>
                Simulated Task Difficulty Buckets (Selection Bias Mechanism)
              </div>
              <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 6 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Difficulty Bucket</th>
                      <th>Tasks</th>
                      <th>Mean Rollouts</th>
                      <th>True Pass Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sim.bucketStats.map((b) => (
                      <tr key={b.bucket}>
                        <td style={{ fontWeight: 600 }}>{b.bucket}</td>
                        <td className="mono">{b.taskCount}</td>
                        <td className="mono">{b.meanRollouts.toFixed(2)}</td>
                        <td className="mono">{ratioPct(b.truePassRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div
              style={{
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 12,
                background: '#fbfcfd',
              }}
            >
              <div className="field-label" style={{ marginBottom: 8 }}>
                Exact Hypergeometric <code className="mono">unbiasedPassAtK(n, c, k)</code> Calculator
              </div>
              <div className="grid-3" style={{ gap: 8, marginBottom: 10 }}>
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label className="field-label" htmlFor="calc-n">
                    Rollouts (n)
                  </label>
                  <input
                    id="calc-n"
                    type="number"
                    min={1}
                    max={200}
                    className="text-input mono"
                    value={calcN}
                    onChange={(e) => setCalcN(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label className="field-label" htmlFor="calc-c">
                    Passes (c)
                  </label>
                  <input
                    id="calc-c"
                    type="number"
                    min={0}
                    max={calcN}
                    className="text-input mono"
                    value={calcC}
                    onChange={(e) => setCalcC(Math.max(0, Number(e.target.value) || 0))}
                  />
                </div>
                <div className="field-group" style={{ marginBottom: 0 }}>
                  <label className="field-label" htmlFor="calc-k">
                    Target (k)
                  </label>
                  <input
                    id="calc-k"
                    type="number"
                    min={1}
                    max={200}
                    className="text-input mono"
                    value={calcK}
                    onChange={(e) => setCalcK(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                }}
              >
                <span className="mono" style={{ fontSize: 12 }}>
                  unbiasedPassAtK({calcN}, {calcC}, {calcK})
                </span>
                <span className={`badge ${calcPassAtK === null ? 'warn' : 'ok'}`}>
                  {calcPassAtK === null ? 'null (invalid n < k or k <= 0)' : ratioPct(calcPassAtK, 2)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
