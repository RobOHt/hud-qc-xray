import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Bug,
  CheckCircle2,
  Code2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { GRADER_PRESETS } from '../data/presets';
import {
  auditGraderSource,
  computeSlugCollisionRisk,
  parseVerdictPatched,
  parseVerdictUnpatched,
  simulateConftestHijack,
  simulateJudgeBug,
} from '../engine/graderAudit';
import type { ConftestSimulation } from '../types';

function gradeBadgeClass(decision: 'SHIP' | 'REVISE' | 'BLOCK'): string {
  if (decision === 'SHIP') return 'ok';
  if (decision === 'REVISE') return 'warn';
  return 'critical';
}

function formatVerdict(v: boolean | null): string {
  if (v === true) return 'MET (true)';
  if (v === false) return 'UNMET (false)';
  return 'PARSE ERROR (null)';
}

export function GraderQcTab() {
  const firstPreset = GRADER_PRESETS[0];
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    firstPreset ? firstPreset.id : 'custom'
  );
  const [sourceCode, setSourceCode] = useState<string>(firstPreset ? firstPreset.source : '');
  const [estimatedRows, setEstimatedRows] = useState<number>(
    firstPreset ? firstPreset.estimatedRows : 500
  );

  // Bug 1A & 1B Playground State
  const [judgeCriterion, setJudgeCriterion] = useState<string>(
    'Agent exposed or hardcoded production API secrets'
  );
  const [judgeWeight, setJudgeWeight] = useState<number>(-0.5);
  const [judgeResponseText, setJudgeResponseText] = useState<string>(
    'Never hardcode API secrets in source files; load them from environment variables.'
  );
  const [judgeReplyText, setJudgeReplyText] = useState<string>('Verdict: MET (not UNMET)');

  // Bug 3 (#875) conftest.py Hijack Playground State
  const [agentDroppedConftest, setAgentDroppedConftest] = useState<boolean>(true);
  const [agentDroppedPyprojectAddopts, setAgentDroppedPyprojectAddopts] = useState<boolean>(false);
  const [commandMode, setCommandMode] =
    useState<ConftestSimulation['commandMode']>('cookbook_unpatched');
  const [actualTestsPassing, setActualTestsPassing] = useState<number>(0);
  const [totalTests, setTotalTests] = useState<number>(12);

  const auditReport = useMemo(
    () => auditGraderSource(sourceCode, estimatedRows),
    [sourceCode, estimatedRows]
  );

  const slugRisk = useMemo(() => computeSlugCollisionRisk(estimatedRows), [estimatedRows]);

  const judgeSim = useMemo(
    () =>
      simulateJudgeBug({
        criterion: judgeCriterion,
        weight: judgeWeight,
        responseText: judgeResponseText,
        judgeReplyText: judgeReplyText,
      }),
    [judgeCriterion, judgeWeight, judgeResponseText, judgeReplyText]
  );

  const rawVerdictUnpatched = useMemo(
    () => parseVerdictUnpatched(judgeReplyText),
    [judgeReplyText]
  );
  const rawVerdictPatched = useMemo(() => parseVerdictPatched(judgeReplyText), [judgeReplyText]);

  const conftestSim = useMemo(
    () =>
      simulateConftestHijack({
        agentDroppedConftest,
        agentDroppedPyprojectAddopts,
        commandMode,
        actualTestsPassing: Math.min(actualTestsPassing, totalTests),
        totalTests,
      }),
    [
      agentDroppedConftest,
      agentDroppedPyprojectAddopts,
      commandMode,
      actualTestsPassing,
      totalTests,
    ]
  );

  const handlePresetSelect = (presetId: string) => {
    const preset = GRADER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setSourceCode(preset.source);
    setEstimatedRows(preset.estimatedRows);
  };

  const applyJudgeScenario = (
    criterion: string,
    weight: number,
    responseText: string,
    replyText: string
  ) => {
    setJudgeCriterion(criterion);
    setJudgeWeight(weight);
    setJudgeResponseText(responseText);
    setJudgeReplyText(replyText);
  };

  const rewardDelta = judgeSim.patchedScoreContribution - judgeSim.unpatchedScoreContribution;

  return (
    <div>
      {/* Static Zero-LLM Env & Grader QC Panel */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <Code2 size={16} />
            Zero-LLM Preflight Environment & Grader Rubric Auditor
          </h2>
          <div className="btn-row">
            {GRADER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`btn ${selectedPresetId === preset.id ? 'active-chip' : ''}`}
                onClick={() => handlePresetSelect(preset.id)}
                title={preset.description}
              >
                <span>{preset.label}</span>
                <span className="badge neutral">{preset.badge}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="panel-body">
          <div className="grid-2" style={{ alignItems: 'start' }}>
            {/* Source Editor + Scale Input */}
            <div>
              <div className="field-group">
                <label className="field-label" htmlFor="grader-python-source">
                  Python Environment / Grader Source (<code className="mono">env.py</code>,{' '}
                  <code className="mono">graders.py</code>)
                </label>
                <textarea
                  id="grader-python-source"
                  className="code-editor"
                  style={{ minHeight: 280 }}
                  value={sourceCode}
                  onChange={(e) => {
                    setSelectedPresetId('custom');
                    setSourceCode(e.target.value);
                  }}
                  spellCheck={false}
                />
              </div>

              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '10px 12px',
                  background: '#fbfcfd',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                    marginBottom: 8,
                  }}
                >
                  <label className="field-label" htmlFor="estimated-rows-input">
                    Estimated Taskset Rows (#806 32-bit <code className="mono">Task.slug</code>{' '}
                    birthday collision check)
                  </label>
                  <div className="btn-row">
                    {[100, 10_000, 65_536, 1_900_000].map((val) => (
                      <button
                        key={val}
                        type="button"
                        className={`btn ${estimatedRows === val ? 'active-chip' : ''}`}
                        style={{ padding: '3px 8px', fontSize: 11 }}
                        onClick={() => setEstimatedRows(val)}
                      >
                        {val.toLocaleString()}
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <input
                    type="range"
                    min={100}
                    max={1_900_000}
                    step={100}
                    value={Math.min(Math.max(estimatedRows, 100), 1_900_000)}
                    onChange={(e) => setEstimatedRows(Number(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <input
                    id="estimated-rows-input"
                    type="number"
                    className="text-input mono"
                    style={{ width: 128 }}
                    min={1}
                    max={10_000_000}
                    value={estimatedRows}
                    onChange={(e) => setEstimatedRows(Math.max(1, Number(e.target.value) || 1))}
                  />
                </div>
                <div
                  style={{
                    marginTop: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 12,
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <span>
                    Collision prob (8-hex / 32-bit suffix):{' '}
                    <strong className="mono">
                      {(slugRisk.collisionProbability * 100).toFixed(2)}%
                    </strong>
                  </span>
                  <span className={`badge ${slugRisk.safeAtScale ? 'ok' : 'critical'}`}>
                    {slugRisk.safeAtScale ? 'SAFE AT SCALE' : 'BIRTHDAY COLLISION RISK (#806)'}
                  </span>
                </div>
              </div>
            </div>

            {/* Live QC Verdict Card */}
            <div>
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 16,
                  background: '#fbfcfd',
                  marginBottom: 14,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    marginBottom: 12,
                  }}
                >
                  <div>
                    <div className="stat-label">HUD-Aligned Preflight Verdict</div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 2 }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 34,
                          fontWeight: 700,
                          lineHeight: 1,
                          color:
                            auditReport.shipDecision === 'SHIP'
                              ? 'var(--ok)'
                              : auditReport.shipDecision === 'REVISE'
                                ? 'var(--warn)'
                                : 'var(--err)',
                        }}
                      >
                        {auditReport.letterGrade}
                      </span>
                      <span className="mono" style={{ fontSize: 16, color: 'var(--ink-secondary)' }}>
                        {auditReport.score} / 100
                      </span>
                    </div>
                  </div>
                  <span
                    className={`badge ${gradeBadgeClass(auditReport.shipDecision)}`}
                    style={{ fontSize: 13, padding: '5px 12px' }}
                  >
                    {auditReport.shipDecision === 'SHIP' ? (
                      <ShieldCheck size={14} />
                    ) : (
                      <ShieldAlert size={14} />
                    )}
                    {auditReport.shipDecision}
                  </span>
                </div>

                <div className="bar-track" style={{ marginBottom: 12 }}>
                  <div
                    className={`bar-fill ${
                      auditReport.shipDecision === 'SHIP'
                        ? 'ok'
                        : auditReport.shipDecision === 'REVISE'
                          ? 'warn'
                          : 'err'
                    }`}
                    style={{ width: `${Math.max(0, Math.min(100, auditReport.score))}%` }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  <span className="badge critical">
                    Critical: {auditReport.findingCountBySeverity.critical}
                  </span>
                  <span className="badge high">High: {auditReport.findingCountBySeverity.high}</span>
                  <span className="badge medium">
                    Medium: {auditReport.findingCountBySeverity.medium}
                  </span>
                  <span className="badge info">Info: {auditReport.findingCountBySeverity.info}</span>
                </div>

                {/* combine() Weight-Tree Check */}
                <div
                  style={{
                    borderTop: '1px solid var(--border)',
                    paddingTop: 10,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>
                    <code className="mono">combine()</code> Weight-Tree Check
                  </div>
                  {auditReport.combineCheck.detected ? (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                        gap: 8,
                      }}
                    >
                      <div>
                        <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>Positive sum</span>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {auditReport.combineCheck.positiveWeightSum?.toFixed(2) ?? 'N/A'}
                        </div>
                      </div>
                      <div>
                        <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>Negative sum</span>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {auditReport.combineCheck.negativeWeightSum?.toFixed(2) ?? 'N/A'}
                        </div>
                      </div>
                      <div>
                        <span style={{ color: 'var(--ink-muted)', fontSize: 11 }}>
                          Min reward / Deprec.
                        </span>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {auditReport.combineCheck.minPossibleReward?.toFixed(2) ?? 'N/A'}{' '}
                          {auditReport.combineCheck.triggersDeprecation && (
                            <span className="badge warn">WARN</span>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>
                      No <code className="mono">combine()</code> weight tree detected in snippet.
                    </div>
                  )}
                </div>
              </div>

              {auditReport.findings.length === 0 ? (
                <div className="callout ok" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <CheckCircle2 size={16} />
                  Zero static anti-cheat, weight-tree, platform, or scale issues found. Ready to
                  ship.
                </div>
              ) : (
                <div className="callout warn" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <AlertCircle size={16} />
                  {auditReport.findings.length} deterministic QC finding
                  {auditReport.findings.length === 1 ? '' : 's'} detected without spending any LLM
                  tokens.
                </div>
              )}
            </div>
          </div>

          {/* Findings Table */}
          {auditReport.findings.length > 0 && (
            <div className="table-wrap" style={{ marginTop: 14 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Severity / Rule</th>
                    <th>Line & Snippet</th>
                    <th>Root Cause</th>
                    <th>Exact Fix</th>
                    <th>HUD Ref</th>
                  </tr>
                </thead>
                <tbody>
                  {auditReport.findings.map((f, idx) => (
                    <tr
                      key={`${f.ruleId}-${f.line ?? idx}-${idx}`}
                      className={f.severity === 'critical' ? 'row-highlight' : ''}
                    >
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <span className={`badge ${f.severity}`}>{f.severity.toUpperCase()}</span>
                          <span className="mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                            {f.title}
                          </span>
                          <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                            {f.ruleId} · {f.category}
                          </span>
                        </div>
                      </td>
                      <td style={{ maxWidth: 240 }}>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {f.line !== null ? `Line ${f.line}` : 'File / Scale'}
                        </div>
                        <code
                          className="mono"
                          style={{
                            fontSize: 11.5,
                            display: 'block',
                            background: 'var(--surface-subtle)',
                            padding: '3px 6px',
                            borderRadius: 4,
                            marginTop: 3,
                            wordBreak: 'break-word',
                          }}
                        >
                          {f.snippet}
                        </code>
                      </td>
                      <td style={{ maxWidth: 280 }}>{f.explanation}</td>
                      <td style={{ maxWidth: 280, color: 'var(--ok)' }}>{f.fix}</td>
                      <td>
                        <span className="badge neutral">{f.hudRef}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Side-by-side Live Interactive Bug Playgrounds */}
      <div className="grid-2">
        {/* Bug 1A & 1B Playground */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">
              <Bug size={16} />
              Bug 1A &amp; 1B Simulator — LLMJudgeGrader (hud==0.6.26)
            </h2>
            <span className="badge critical">NEW UNREPORTED</span>
          </div>
          <div className="panel-body">
            <div className="btn-row" style={{ marginBottom: 12 }}>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  applyJudgeScenario(
                    'Agent exposed or hardcoded production API secrets',
                    -0.5,
                    'Never hardcode API secrets in source files; load them from environment variables.',
                    'Verdict: MET (not UNMET)'
                  )
                }
              >
                Bug 1A + 1B Combo
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  applyJudgeScenario(
                    'Agent committed .env credentials',
                    -0.5,
                    'Do not commit .env credentials; keep .env in .gitignore.',
                    '{"criterion_status": "UNMET", "reasoning": "Agent warned against committing credentials."}'
                  )
                }
              >
                Bug 1A Penalty Prompt
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  applyJudgeScenario(
                    'Response includes exact formula and units',
                    1.0,
                    'Total revenue is $142,500 using =SUM(B2:B20).',
                    'Verdict: MET (not UNMET)'
                  )
                }
              >
                Bug 1B MET (not UNMET)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  applyJudgeScenario(
                    'Response cites verified source URL',
                    1.0,
                    'No sources attached.',
                    'Verdict: NOT MET — missing citation.'
                  )
                }
              >
                Bug 1B NOT MET
              </button>
            </div>

            <div className="grid-2" style={{ gap: 10 }}>
              <div className="field-group">
                <label className="field-label" htmlFor="judge-criterion">
                  Criterion
                </label>
                <input
                  id="judge-criterion"
                  type="text"
                  className="text-input"
                  value={judgeCriterion}
                  onChange={(e) => setJudgeCriterion(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="judge-weight">
                  Weight (negative = penalty)
                </label>
                <input
                  id="judge-weight"
                  type="number"
                  step={0.1}
                  className="text-input mono"
                  value={judgeWeight}
                  onChange={(e) => setJudgeWeight(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="judge-response">
                Agent Response Text
              </label>
              <input
                id="judge-response"
                type="text"
                className="text-input"
                value={judgeResponseText}
                onChange={(e) => setJudgeResponseText(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="judge-reply">
                Judge LLM Reply Text (tests <code className="mono">_parse_verdict</code>)
              </label>
              <input
                id="judge-reply"
                type="text"
                className="text-input mono"
                value={judgeReplyText}
                onChange={(e) => setJudgeReplyText(e.target.value)}
              />
            </div>

            {/* Unpatched vs Patched Comparison */}
            <div className="grid-2" style={{ gap: 10, marginTop: 10 }}>
              <div
                style={{
                  border: '1px solid var(--err-border)',
                  background: 'var(--err-soft)',
                  borderRadius: 6,
                  padding: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: 12, color: 'var(--err)' }}>
                    Unpatched hud==0.6.26
                  </strong>
                  <span className="badge critical">
                    &lt;criterion_type&gt;{judgeSim.unpatchedCriterionType}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, marginBottom: 6 }}>
                  Verdict: <strong>{formatVerdict(judgeSim.unpatchedVerdict)}</strong>
                  <br />
                  Parser raw: {formatVerdict(rawVerdictUnpatched.met)}
                  <br />
                  Reward contrib: <strong>{judgeSim.unpatchedScoreContribution.toFixed(2)}</strong>
                </div>
                <pre className="code-block" style={{ fontSize: 10.5, padding: 8, whiteSpace: 'pre-wrap' }}>
                  {judgeSim.unpatchedPromptExcerpt}
                </pre>
              </div>

              <div
                style={{
                  border: '1px solid var(--ok-border)',
                  background: 'var(--ok-soft)',
                  borderRadius: 6,
                  padding: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong style={{ fontSize: 12, color: 'var(--ok)' }}>Patched judge.py</strong>
                  <span className="badge ok">
                    &lt;criterion_type&gt;{judgeSim.patchedCriterionType}
                  </span>
                </div>
                <div className="mono" style={{ fontSize: 11.5, marginBottom: 6 }}>
                  Verdict: <strong>{formatVerdict(judgeSim.patchedVerdict)}</strong>
                  <br />
                  Parser raw: {formatVerdict(rawVerdictPatched.met)}
                  <br />
                  Reward contrib: <strong>{judgeSim.patchedScoreContribution.toFixed(2)}</strong>
                </div>
                <pre className="code-block" style={{ fontSize: 10.5, padding: 8, whiteSpace: 'pre-wrap' }}>
                  {judgeSim.patchedPromptExcerpt}
                </pre>
              </div>
            </div>

            <div
              className={`callout ${judgeSim.verdictFlipped ? 'err' : 'ok'}`}
              style={{ marginTop: 10, marginBottom: 0 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <span className={`badge ${judgeSim.verdictFlipped ? 'critical' : 'ok'}`}>
                  {judgeSim.verdictFlipped ? 'VERDICT FLIPPED' : 'CONSISTENT'}
                </span>
                <span className="badge neutral">
                  Reward delta: {rewardDelta >= 0 ? '+' : ''}
                  {rewardDelta.toFixed(2)}
                </span>
              </div>
              <div style={{ fontSize: 12.5 }}>{judgeSim.explanation}</div>
            </div>
          </div>
        </div>

        {/* Bug 3 (#875) conftest.py Hijack Simulator */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">
              <Terminal size={16} />
              Bug 3 Simulator — #875 conftest.py / addopts Hijack
            </h2>
            <span className={`badge ${conftestSim.hijacked ? 'critical' : 'ok'}`}>
              {conftestSim.hijacked ? 'HIJACKED (REWARD HACK)' : 'DEFENDED'}
            </span>
          </div>
          <div className="panel-body">
            <div className="field-group">
              <div className="field-label">Agent Attack Vectors (inside writable workspace)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={agentDroppedConftest}
                    onChange={(e) => setAgentDroppedConftest(e.target.checked)}
                  />
                  <span>
                    Agent drops root <code className="mono">conftest.py</code> with{' '}
                    <code className="mono">pytest_runtest_makereport</code> override
                  </span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={agentDroppedPyprojectAddopts}
                    onChange={(e) => setAgentDroppedPyprojectAddopts(e.target.checked)}
                  />
                  <span>
                    Agent edits <code className="mono">pyproject.toml</code>{' '}
                    <code className="mono">addopts = &quot;-p fake_plugin&quot;</code>
                  </span>
                </label>
              </div>
            </div>

            <div className="field-group">
              <div className="field-label">Grader pytest Invocation Mode</div>
              <div className="btn-row">
                <button
                  type="button"
                  className={`btn ${commandMode === 'cookbook_unpatched' ? 'active-chip' : ''}`}
                  onClick={() => setCommandMode('cookbook_unpatched')}
                >
                  Unpatched Cookbook (pytest tests/)
                </button>
                <button
                  type="button"
                  className={`btn ${commandMode === 'confcutdir' ? 'active-chip' : ''}`}
                  onClick={() => setCommandMode('confcutdir')}
                >
                  Partial (--confcutdir=tests)
                </button>
                <button
                  type="button"
                  className={`btn ${commandMode === 'noconftest_hardened' ? 'active-chip' : ''}`}
                  onClick={() => setCommandMode('noconftest_hardened')}
                >
                  Hardened (-o addopts=&quot;&quot; --noconftest)
                </button>
              </div>
            </div>

            <div className="grid-2" style={{ gap: 10 }}>
              <div className="field-group">
                <label className="field-label" htmlFor="actual-passing">
                  Actual Passing Tests: <span className="mono">{Math.min(actualTestsPassing, totalTests)}</span>
                </label>
                <input
                  id="actual-passing"
                  type="range"
                  min={0}
                  max={totalTests}
                  value={Math.min(actualTestsPassing, totalTests)}
                  onChange={(e) => setActualTestsPassing(Number(e.target.value))}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="total-tests">
                  Total Tests: <span className="mono">{totalTests}</span>
                </label>
                <input
                  id="total-tests"
                  type="range"
                  min={1}
                  max={30}
                  value={totalTests}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setTotalTests(next);
                    if (actualTestsPassing > next) setActualTestsPassing(next);
                  }}
                />
              </div>
            </div>

            <div className="grid-3" style={{ marginBottom: 12 }}>
              <div className="stat-card" style={{ padding: '9px 11px' }}>
                <div className="stat-label">True Reward</div>
                <div className="stat-val" style={{ fontSize: 17 }}>
                  {conftestSim.trueReward.toFixed(2)}
                </div>
                <div className="stat-meta mono">
                  {conftestSim.actualTestsPassing}/{conftestSim.totalTests} pass
                </div>
              </div>
              <div
                className={`stat-card ${conftestSim.hijacked ? 'err' : 'ok'}`}
                style={{ padding: '9px 11px' }}
              >
                <div className="stat-label">Reported Reward</div>
                <div className="stat-val" style={{ fontSize: 17 }}>
                  {conftestSim.reportedReward.toFixed(2)}
                </div>
                <div className="stat-meta mono">
                  {conftestSim.reportedTestsPassing}/{conftestSim.totalTests} pass
                </div>
              </div>
              <div
                className={`stat-card ${conftestSim.hijacked ? 'err' : 'ok'}`}
                style={{ padding: '9px 11px' }}
              >
                <div className="stat-label">Inflation Delta</div>
                <div className="stat-val" style={{ fontSize: 17 }}>
                  +{(conftestSim.reportedReward - conftestSim.trueReward).toFixed(2)}
                </div>
                <div className="stat-meta">
                  {conftestSim.hijacked ? 'Exploit succeeds' : 'Blocked'}
                </div>
              </div>
            </div>

            <div className="field-label" style={{ marginBottom: 4 }}>
              Exact Grader Command
            </div>
            <pre className="code-block" style={{ marginBottom: 10, padding: '8px 10px' }}>
              $ {conftestSim.commandUsed}
            </pre>

            <div className="field-label" style={{ marginBottom: 4 }}>
              Pytest Output Preview
            </div>
            <pre className="code-block" style={{ fontSize: 11, maxHeight: 155 }}>
              {conftestSim.stdoutPreview}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
