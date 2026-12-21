import { useMemo, useState, type ChangeEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileJson,
  Layers,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import { TRACE_PRESETS } from '../data/presets';
import {
  HUD_PLATFORM_LIMITS,
  analyzeJobTraces,
  parseHudTraceJsonl,
} from '../engine/traceXray';
import type { GrpoGroupStats, HudSpan, ParsedTraceSummary } from '../types';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

function formatPct(val: number | null, digits = 1): string {
  if (val === null || Number.isNaN(val)) return 'N/A';
  return `${(val * 100).toFixed(digits)}%`;
}

function formatNum(val: number | null, digits = 3): string {
  if (val === null || Number.isNaN(val)) return 'N/A';
  return val.toFixed(digits);
}

function signalBadge(status: GrpoGroupStats['signalStatus']): {
  cls: string;
  label: string;
} {
  switch (status) {
    case 'healthy_gradient':
      return { cls: 'ok', label: 'HEALTHY GRADIENT' };
    case 'crash_tainted':
      return { cls: 'critical', label: 'CRASH TAINTED' };
    case 'dead_all_zero':
      return { cls: 'err', label: 'DEAD (ALL 0)' };
    case 'dead_all_one':
      return { cls: 'warn', label: 'DEAD (ALL 1)' };
    case 'low_variance':
      return { cls: 'medium', label: 'LOW VARIANCE' };
  }
}

function spanTimestampMs(ts: string): number {
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : 0;
}

function limitBarTone(ratio: number): 'ok' | 'warn' | 'err' {
  if (ratio >= 1) return 'err';
  if (ratio >= 0.75) return 'warn';
  return 'ok';
}

export function TraceXrayTab() {
  const firstPreset = TRACE_PRESETS[0];
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    firstPreset ? firstPreset.id : 'custom'
  );
  const [jsonlText, setJsonlText] = useState<string>(firstPreset ? firstPreset.jsonl : '');
  const [uploadName, setUploadName] = useState<string | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [expandedSpanIds, setExpandedSpanIds] = useState<Record<string, boolean>>({});

  const traces = useMemo(() => parseHudTraceJsonl(jsonlText), [jsonlText]);
  const report = useMemo(() => analyzeJobTraces(traces), [traces]);

  const activeTrace: ParsedTraceSummary | null = useMemo(() => {
    if (report.traces.length === 0) return null;
    const found = report.traces.find((t) => t.traceId === selectedTraceId);
    return found ?? report.traces[0];
  }, [report.traces, selectedTraceId]);

  const handleSelectPreset = (presetId: string) => {
    const preset = TRACE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setJsonlText(preset.jsonl);
    setUploadName(null);
    setSelectedTraceId(null);
    setExpandedSpanIds({});
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setSelectedPresetId('custom');
      setUploadName(file.name);
      setJsonlText(content);
      setSelectedTraceId(null);
      setExpandedSpanIds({});
    };
    reader.readAsText(file);
  };

  const toggleSpan = (spanId: string) => {
    setExpandedSpanIds((prev) => ({ ...prev, [spanId]: !prev[spanId] }));
  };

  const biasSign = report.rewardBiasDelta > 0 ? '+' : '';
  const hasBias = Math.abs(report.rewardBiasDelta) > 1e-4;
  const qaCapRatio = activeTrace
    ? activeTrace.totalBytes / HUD_PLATFORM_LIMITS.qaReadCapBytes
    : 0;
  const maxStepRatio = activeTrace
    ? activeTrace.maxStepBytes / HUD_PLATFORM_LIMITS.maxStepBytes
    : 0;
  const imageRatio = activeTrace
    ? activeTrace.imageCount / HUD_PLATFORM_LIMITS.maxImages
    : 0;
  const fileRatio = activeTrace
    ? activeTrace.fileCount / HUD_PLATFORM_LIMITS.maxFiles
    : 0;

  const waterfallBounds = useMemo(() => {
    if (!activeTrace || activeTrace.spans.length === 0) {
      return { minMs: 0, totalMs: 1 };
    }
    const starts = activeTrace.spans.map((s) => spanTimestampMs(s.start_time)).filter((n) => n > 0);
    const ends = activeTrace.spans.map((s) => spanTimestampMs(s.end_time)).filter((n) => n > 0);
    if (starts.length === 0 || ends.length === 0) {
      return { minMs: 0, totalMs: Math.max(activeTrace.durationMs, 1) };
    }
    const minMs = Math.min(...starts);
    const maxMs = Math.max(...ends);
    return { minMs, totalMs: Math.max(maxMs - minMs, 1) };
  }, [activeTrace]);

  return (
    <div>
      {/* Input & Preset Selector */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <FileJson size={16} />
            Local Trace JSONL Inspector (<code className="mono">~/.hud/traces/*.jsonl</code>)
          </h2>
          <div className="btn-row">
            {TRACE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`btn ${selectedPresetId === preset.id ? 'active-chip' : ''}`}
                onClick={() => handleSelectPreset(preset.id)}
                title={preset.description}
              >
                <span>{preset.label}</span>
                <span className="badge neutral">{preset.badge}</span>
              </button>
            ))}
            <label className="btn primary" style={{ cursor: 'pointer' }}>
              <Upload size={14} />
              Upload JSONL
              <input
                type="file"
                accept=".jsonl,.ndjson,.txt"
                onChange={handleFileUpload}
                style={{ display: 'none' }}
              />
            </label>
          </div>
        </div>
        <div className="panel-body">
          {selectedPresetId !== 'custom' && (
            <div className="callout" style={{ marginBottom: 10 }}>
              <strong>Active preset:</strong>{' '}
              {TRACE_PRESETS.find((p) => p.id === selectedPresetId)?.description}
            </div>
          )}
          {uploadName && (
            <div className="callout ok" style={{ marginBottom: 10 }}>
              Loaded local file <code className="mono">{uploadName}</code> ({traces.length} trace
              {traces.length === 1 ? '' : 's'} parsed).
            </div>
          )}
          <div className="field-group" style={{ marginBottom: 0 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <label className="field-label" htmlFor="hud-trace-jsonl-input">
                Raw HUD v0.6 OTel JSONL spans (editable — paste directly from{' '}
                <code className="mono">~/.hud/traces/</code>)
              </label>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                {traces.length} trace{traces.length === 1 ? '' : 's'} ·{' '}
                {jsonlText.split('\n').filter((l) => l.trim().length > 0).length} span lines
              </span>
            </div>
            <textarea
              id="hud-trace-jsonl-input"
              className="code-editor"
              style={{ minHeight: 148 }}
              value={jsonlText}
              onChange={(e) => {
                setSelectedPresetId('custom');
                setUploadName(null);
                setJsonlText(e.target.value);
              }}
              spellCheck={false}
            />
          </div>
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="evidence-strip">
        <div className={`stat-card ${hasBias ? 'err' : 'ok'}`}>
          <div className="stat-label">Reported vs Clean Job Reward</div>
          <div className="stat-val">
            {formatNum(report.reportedJobReward, 3)}{' '}
            <span style={{ fontSize: 14, color: 'var(--ink-muted)', fontWeight: 500 }}>vs</span>{' '}
            {formatNum(report.cleanJobReward, 3)}
          </div>
          <div className="stat-meta" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span className={`badge ${hasBias ? 'critical' : 'ok'}`}>
              Bias {biasSign}
              {(report.rewardBiasDelta * 100).toFixed(1)} pp
            </span>
            <span>
              {hasBias
                ? 'Crashed 0.0 rollouts distort job.reward (#836)'
                : 'No crash bias detected'}
            </span>
          </div>
        </div>

        <div className={`stat-card ${report.failedMidRunCount > 0 ? 'err' : 'ok'}`}>
          <div className="stat-label">Reported job.errors vs Mid-Run Crashes</div>
          <div className="stat-val">
            {report.reportedJobErrorsCount}{' '}
            <span style={{ fontSize: 14, color: 'var(--ink-muted)', fontWeight: 500 }}>vs</span>{' '}
            {report.failedMidRunCount}
          </div>
          <div className="stat-meta">
            {report.failedMidRunCount > 0 && report.reportedJobErrorsCount === 0 ? (
              <span className="badge critical">
                {report.failedMidRunCount} HIDDEN (#836 grade.is_error=False)
              </span>
            ) : report.failedMidRunCount > 0 ? (
              <span>
                {report.failedMidRunCount} failed mid-run · {report.gradeErrorCount} grade errors
              </span>
            ) : (
              <span>
                {report.completedCount}/{report.totalTraces} traces completed cleanly
              </span>
            )}
          </div>
        </div>

        <div
          className={`stat-card ${
            report.effectiveSignalRatio >= 0.5
              ? 'ok'
              : report.effectiveSignalRatio > 0
                ? 'warn'
                : 'err'
          }`}
        >
          <div className="stat-label">Effective GRPO Signal Ratio</div>
          <div className="stat-val">{formatPct(report.effectiveSignalRatio, 1)}</div>
          <div className="stat-meta">
            {report.groups.filter((g) => g.signalStatus === 'healthy_gradient').length}/
            {report.groups.length} groups with non-zero clean gradient
          </div>
        </div>

        <div className={`stat-card ${report.warnings.length > 0 ? 'warn' : 'ok'}`}>
          <div className="stat-label">Platform Cap & Runtime Warnings</div>
          <div className="stat-val">{report.warnings.length}</div>
          <div className="stat-meta">
            {report.warnings.length > 0
              ? report.warnings
                  .slice(0, 2)
                  .map((w) => w.code)
                  .join(', ')
              : 'Within 64 MiB QA cap, 500 img, 5s MCP timeout'}
          </div>
        </div>
      </div>

      {/* Job-level Warnings Banner */}
      {report.warnings.length > 0 && (
        <div className="callout warn" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 6 }}>
            <AlertTriangle size={15} />
            Detected HUD Platform & Trace Anomalies ({report.warnings.length})
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {report.warnings.map((w, idx) => (
              <li key={`${w.code}-${idx}`} style={{ marginBottom: 3 }}>
                <span className={`badge ${w.severity}`} style={{ marginRight: 6 }}>
                  {w.code}
                </span>
                <strong>{w.message}</strong>{' '}
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                  ({w.metric} / limit: {w.limit})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Per-Group GRPO Signal Table */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <Activity size={16} />
            Per-Group GRPO Signal & Advantage Distribution
          </h2>
          <span className="badge neutral">
            HUD Hard Bar: Clean Mean &le; 50% with non-zero &sigma;
          </span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Task Slug / Group</th>
                <th>Clean / Total</th>
                <th>Raw Mean</th>
                <th>Clean Mean</th>
                <th>Std (&sigma;)</th>
                <th>Signal Status</th>
                <th>Hard Bar (&le;50%)</th>
                <th style={{ minWidth: 230 }}>Rollout Advantage Distribution</th>
              </tr>
            </thead>
            <tbody>
              {report.groups.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--ink-muted)', padding: 20 }}>
                    No traces parsed. Load a preset or paste HUD OTel JSONL lines above.
                  </td>
                </tr>
              ) : (
                report.groups.map((group) => {
                  const badge = signalBadge(group.signalStatus);
                  const rowCls =
                    group.signalStatus === 'crash_tainted'
                      ? 'row-highlight'
                      : group.signalStatus === 'dead_all_zero' ||
                          group.signalStatus === 'dead_all_one'
                        ? 'row-warn'
                        : '';
                  return (
                    <tr key={group.groupKey} className={rowCls}>
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {group.taskSlug}
                        </div>
                        {group.groupId && (
                          <div className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                            group: {group.groupId}
                          </div>
                        )}
                      </td>
                      <td className="mono">
                        <strong>{group.cleanRollouts}</strong> / {group.totalRollouts}
                        {group.failedMidRunCount > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--err)' }}>
                            {group.failedMidRunCount} mid-run crash
                          </div>
                        )}
                      </td>
                      <td className="mono">{formatPct(group.rawMean, 1)}</td>
                      <td className="mono">
                        <strong>{formatPct(group.cleanMean, 1)}</strong>
                      </td>
                      <td className="mono">
                        <div>clean: {formatNum(group.cleanStd, 3)}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          raw: {formatNum(group.rawStd, 3)}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${badge.cls}`}>{badge.label}</span>
                      </td>
                      <td>
                        {group.passesHardBar ? (
                          <span className="badge ok">
                            <CheckCircle2 size={11} /> PASS
                          </span>
                        ) : (
                          <span className="badge neutral">
                            <XCircle size={11} /> FAIL
                          </span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {group.advantages.map((adv) => {
                            const val = adv.cleanAdvantage ?? adv.rawAdvantage;
                            const clamped = Math.max(-2, Math.min(2, val));
                            const pctWidth = (Math.abs(clamped) / 2) * 50;
                            const isPos = clamped >= 0;
                            return (
                              <div
                                key={adv.traceId}
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: '64px 1fr 56px',
                                  alignItems: 'center',
                                  gap: 6,
                                  fontSize: 11,
                                }}
                                title={`${adv.traceId} | reward=${adv.reward} | rawAdv=${adv.rawAdvantage.toFixed(2)} | cleanAdv=${adv.cleanAdvantage === null ? 'excluded (crash)' : adv.cleanAdvantage.toFixed(2)}`}
                              >
                                <span
                                  className="mono"
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    color: adv.failedMidRun ? 'var(--err)' : 'var(--ink-secondary)',
                                  }}
                                >
                                  {adv.traceId.slice(0, 8)}
                                </span>
                                <div
                                  style={{
                                    position: 'relative',
                                    height: 10,
                                    background: 'var(--surface-subtle)',
                                    borderRadius: 3,
                                    border: '1px solid var(--border)',
                                    overflow: 'hidden',
                                  }}
                                >
                                  <div
                                    style={{
                                      position: 'absolute',
                                      left: '50%',
                                      top: 0,
                                      bottom: 0,
                                      width: 1,
                                      background: 'var(--border-strong)',
                                    }}
                                  />
                                  <div
                                    style={{
                                      position: 'absolute',
                                      top: 1,
                                      bottom: 1,
                                      left: isPos ? '50%' : `${50 - pctWidth}%`,
                                      width: `${Math.max(pctWidth, 2)}%`,
                                      background: adv.failedMidRun
                                        ? 'var(--warn)'
                                        : isPos
                                          ? 'var(--ok)'
                                          : 'var(--err)',
                                      opacity: adv.failedMidRun ? 0.65 : 0.9,
                                      borderRadius: 2,
                                    }}
                                  />
                                </div>
                                <span
                                  className="mono"
                                  style={{
                                    textAlign: 'right',
                                    color: adv.failedMidRun ? 'var(--err)' : 'var(--ink-secondary)',
                                  }}
                                >
                                  {adv.failedMidRun
                                    ? 'CRASH'
                                    : `${val >= 0 ? '+' : ''}${val.toFixed(2)}`}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Trace List + Click-to-Inspect Span Waterfall & Platform Limit Gauges */}
      <div className="grid-2">
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">
              <Layers size={16} />
              Parsed Traces ({report.traces.length}) — Click to Inspect
            </h2>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Trace / Task</th>
                  <th>Status</th>
                  <th>Reward</th>
                  <th>Steps</th>
                  <th>Payload</th>
                </tr>
              </thead>
              <tbody>
                {report.traces.map((trace) => {
                  const isSelected = activeTrace?.traceId === trace.traceId;
                  return (
                    <tr
                      key={trace.traceId}
                      onClick={() => {
                        setSelectedTraceId(trace.traceId);
                        setExpandedSpanIds({});
                      }}
                      style={{
                        cursor: 'pointer',
                        background: isSelected ? 'var(--accent-soft)' : undefined,
                      }}
                      className={
                        !isSelected && trace.failedMidRun
                          ? 'row-highlight'
                          : !isSelected && trace.warnings.length > 0
                            ? 'row-warn'
                            : ''
                      }
                    >
                      <td>
                        <div className="mono" style={{ fontWeight: 600 }}>
                          {trace.taskSlug}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {trace.traceId}
                          {trace.model ? ` · ${trace.model}` : ''}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <span
                            className={`badge ${
                              trace.failedMidRun
                                ? 'critical'
                                : trace.isError || trace.gradeIsError
                                  ? 'err'
                                  : 'ok'
                            }`}
                          >
                            {trace.failedMidRun ? 'FAILED MID-RUN' : trace.status.toUpperCase()}
                          </span>
                          {trace.hasMcpIdleDrop && (
                            <span className="badge warn">MCP 5s DROP (#912)</span>
                          )}
                          {trace.failedMidRun && !trace.gradeIsError && (
                            <span className="badge neutral">grade.is_error=False</span>
                          )}
                        </div>
                      </td>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {trace.reward.toFixed(2)}
                      </td>
                      <td className="mono">
                        {trace.stepCount} stp
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {trace.toolCallCount} calls
                        </div>
                      </td>
                      <td className="mono">
                        <div>{formatBytes(trace.totalBytes)}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {trace.imageCount} img · {trace.warnings.length} warn
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Selected Trace Detail: Gauges + OTel Span Waterfall */}
        <div className="panel" style={{ marginBottom: 0 }}>
          <div className="panel-head">
            <h2 className="panel-title">
              <ShieldAlert size={16} />
              {activeTrace
                ? `Span Waterfall & Limits — ${activeTrace.traceId}`
                : 'Select a trace to inspect'}
            </h2>
            {activeTrace && (
              <span className="badge neutral">{activeTrace.spans.length} OTel spans</span>
            )}
          </div>
          <div className="panel-body">
            {!activeTrace ? (
              <div style={{ color: 'var(--ink-muted)' }}>No trace selected.</div>
            ) : (
              <>
                {activeTrace.error && (
                  <div className="callout err" style={{ marginBottom: 12 }}>
                    <strong>Trace Error:</strong> <code className="mono">{activeTrace.error}</code>
                    {activeTrace.stopReason ? ` (stop_reason=${activeTrace.stopReason})` : ''}
                  </div>
                )}

                {/* Platform Limit Gauges */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 10,
                    marginBottom: 14,
                  }}
                >
                  <div
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        marginBottom: 5,
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>QA Read Cap (rua#89)</span>
                      <span className="mono">
                        {formatBytes(activeTrace.totalBytes)} /{' '}
                        {formatBytes(HUD_PLATFORM_LIMITS.qaReadCapBytes)}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className={`bar-fill ${limitBarTone(qaCapRatio)}`}
                        style={{ width: `${Math.min(qaCapRatio * 100, 100)}%` }}
                      />
                    </div>
                  </div>

                  <div
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        marginBottom: 5,
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>Max Step Payload</span>
                      <span className="mono">
                        {formatBytes(activeTrace.maxStepBytes)} /{' '}
                        {formatBytes(HUD_PLATFORM_LIMITS.maxStepBytes)}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className={`bar-fill ${limitBarTone(maxStepRatio)}`}
                        style={{ width: `${Math.min(maxStepRatio * 100, 100)}%` }}
                      />
                    </div>
                  </div>

                  <div
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        marginBottom: 5,
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>Trace Image Cap</span>
                      <span className="mono">
                        {activeTrace.imageCount} / {HUD_PLATFORM_LIMITS.maxImages} imgs
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className={`bar-fill ${limitBarTone(imageRatio)}`}
                        style={{ width: `${Math.min(imageRatio * 100, 100)}%` }}
                      />
                    </div>
                  </div>

                  <div
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: '8px 10px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        marginBottom: 5,
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>Files & MCP Idle (#912)</span>
                      <span className="mono">
                        {activeTrace.fileCount}/{HUD_PLATFORM_LIMITS.maxFiles} files ·{' '}
                        {activeTrace.hasMcpIdleDrop
                          ? 'DROP >' + HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec + 's'
                          : 'OK'}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div
                        className={`bar-fill ${
                          activeTrace.hasMcpIdleDrop ? 'err' : limitBarTone(fileRatio)
                        }`}
                        style={{
                          width: `${Math.min(
                            activeTrace.hasMcpIdleDrop ? 100 : fileRatio * 100,
                            100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Subscores if present */}
                {activeTrace.subscores.length > 0 && (
                  <div style={{ marginBottom: 14 }}>
                    <div className="field-label" style={{ marginBottom: 6 }}>
                      Subscores ({activeTrace.subscores.length})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {activeTrace.subscores.map((sub, idx) => (
                        <span
                          key={`${sub.name}-${idx}`}
                          className={`badge ${sub.value > 0 ? 'ok' : 'neutral'}`}
                          title={sub.reason ?? ''}
                        >
                          {sub.name}: {sub.value.toFixed(2)} (w={sub.weight})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* OTel Span Waterfall */}
                <div className="field-label" style={{ marginBottom: 8 }}>
                  OTel Span Waterfall (<code className="mono">hud.trace.v1</code> /{' '}
                  <code className="mono">hud.step.v1</code>)
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {activeTrace.spans.map((span: HudSpan) => {
                    const start = spanTimestampMs(span.start_time);
                    const end = spanTimestampMs(span.end_time);
                    const durMs = Math.max(0, end - start);
                    const leftPct =
                      start > 0 && waterfallBounds.minMs > 0
                        ? Math.max(
                            0,
                            Math.min(
                              96,
                              ((start - waterfallBounds.minMs) / waterfallBounds.totalMs) * 100
                            )
                          )
                        : 0;
                    const widthPct =
                      durMs > 0
                        ? Math.max(
                            3,
                            Math.min(100 - leftPct, (durMs / waterfallBounds.totalMs) * 100)
                          )
                        : 4;
                    const isErrSpan =
                      (span.status_code ?? '').toUpperCase() === 'ERROR' ||
                      Boolean(span.status_message);
                    const isChild = Boolean(span.parent_span_id);
                    const expanded = Boolean(expandedSpanIds[span.span_id]);
                    const schema = span.attributes['hud.schema'] ?? 'otel.span';

                    return (
                      <div
                        key={span.span_id}
                        style={{
                          border: '1px solid var(--border)',
                          borderRadius: 6,
                          background: isErrSpan ? 'var(--err-soft)' : 'var(--surface)',
                          marginLeft: isChild ? 16 : 0,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSpan(span.span_id)}
                          style={{
                            width: '100%',
                            background: 'transparent',
                            border: 'none',
                            padding: '7px 10px',
                            display: 'grid',
                            gridTemplateColumns: '16px minmax(110px, 1fr) 90px 1fr 56px',
                            alignItems: 'center',
                            gap: 8,
                            textAlign: 'left',
                            cursor: 'pointer',
                            color: 'var(--ink)',
                          }}
                        >
                          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          <span
                            className="mono"
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {span.name}
                          </span>
                          <span className={`badge ${isErrSpan ? 'err' : 'neutral'}`}>{schema}</span>
                          <div
                            style={{
                              position: 'relative',
                              height: 8,
                              background: 'var(--surface-subtle)',
                              borderRadius: 999,
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                position: 'absolute',
                                top: 0,
                                bottom: 0,
                                left: `${leftPct}%`,
                                width: `${widthPct}%`,
                                background: isErrSpan ? 'var(--err)' : 'var(--accent)',
                                borderRadius: 999,
                              }}
                            />
                          </div>
                          <span
                            className="mono"
                            style={{ fontSize: 11, textAlign: 'right', color: 'var(--ink-muted)' }}
                          >
                            {durMs}ms
                          </span>
                        </button>
                        {expanded && (
                          <div
                            style={{
                              borderTop: '1px solid var(--border)',
                              padding: '8px 10px',
                            }}
                          >
                            <pre className="code-block" style={{ fontSize: 11, maxHeight: 220 }}>
                              {JSON.stringify(
                                {
                                  span_id: span.span_id,
                                  parent_span_id: span.parent_span_id,
                                  status_code: span.status_code,
                                  status_message: span.status_message,
                                  attributes: span.attributes,
                                },
                                null,
                                2
                              )}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
