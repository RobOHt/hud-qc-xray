import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Filter,
  FlaskConical,
  GitCompare,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { COMBINED_PATCH_TEXT, HUD_PATCHES } from '../data/patches';
import type { EvalCategory, EvalSuiteSummary } from '../types';

interface EvalsPatchesTabProps {
  suite: EvalSuiteSummary;
  onRerunEvals: () => void;
  runCount: number;
}

const CATEGORY_META: Array<{ id: EvalCategory; label: string }> = [
  { id: 'judge_penalty_verdict', label: 'Judge Penalty & Verdict' },
  { id: 'crash_grpo_trace', label: 'Crash & GRPO Trace' },
  { id: 'grader_anticheat_qc', label: 'Grader Anti-Cheat QC' },
  { id: 'leaderboard_monotonicity', label: 'Leaderboard Monotonicity' },
];

function categoryLabel(cat: EvalCategory): string {
  return CATEGORY_META.find((c) => c.id === cat)?.label ?? cat;
}

function renderUnifiedDiff(diff: string) {
  const lines = diff.split('\n');
  return lines.map((line, idx) => {
    let cls = '';
    if (line.startsWith('@@')) {
      cls = 'diff-hunk';
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      cls = 'diff-add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cls = 'diff-del';
    }
    return (
      <div key={idx} className={cls}>
        {line === '' ? ' ' : line}
      </div>
    );
  });
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.focus();
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

export function EvalsPatchesTab({ suite, onRerunEvals, runCount }: EvalsPatchesTabProps) {
  const [activeCategory, setActiveCategory] = useState<'all' | EvalCategory>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const visibleCases =
    activeCategory === 'all'
      ? suite.cases
      : suite.cases.filter((c) => c.category === activeCategory);

  const passRatePct = suite.total > 0 ? (suite.passed / suite.total) * 100 : 0;

  const handleCopy = async (id: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 2000);
    }
  };

  return (
    <div>
      {/* 64-Case Deterministic Eval Harness */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <FlaskConical size={16} />
            64-Case Deterministic Eval Harness (4 &times; 16 Categories)
          </h2>
          <div className="btn-row">
            <span className={`badge ${suite.failed === 0 ? 'ok' : 'critical'}`}>
              {suite.passed}/{suite.total} PASS ({passRatePct.toFixed(1)}%)
            </span>
            <span className="badge neutral">
              Run #{runCount} · {suite.durationMs.toFixed(1)} ms
            </span>
            <button type="button" className="btn primary" onClick={onRerunEvals}>
              <RefreshCw size={13} />
              Re-run 64 evals
            </button>
          </div>
        </div>
        <div className="panel-body">
          {/* Progress Bar */}
          <div style={{ marginBottom: 14 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 12,
                marginBottom: 5,
              }}
            >
              <span style={{ fontWeight: 600 }}>Deterministic Eval Suite Pass Rate</span>
              <span className="mono">
                {suite.passed} passed · {suite.failed} failed · {suite.total} total
              </span>
            </div>
            <div className="bar-track" style={{ height: 10 }}>
              <div
                className={`bar-fill ${suite.failed === 0 ? 'ok' : 'err'}`}
                style={{ width: `${passRatePct}%` }}
              />
            </div>
          </div>

          {/* Category Filter Chips */}
          <div className="btn-row" style={{ marginBottom: 14 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
              <Filter size={13} /> Filter:
            </span>
            <button
              type="button"
              className={`btn ${activeCategory === 'all' ? 'active-chip' : ''}`}
              onClick={() => setActiveCategory('all')}
            >
              All ({suite.total})
            </button>
            {CATEGORY_META.map((cat) => {
              const counts = suite.byCategory[cat.id];
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`btn ${activeCategory === cat.id ? 'active-chip' : ''}`}
                  onClick={() => setActiveCategory(cat.id)}
                >
                  <span>{cat.label}</span>
                  <span className={`badge ${counts.passed === counts.total ? 'ok' : 'err'}`}>
                    {counts.passed}/{counts.total}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Case Table */}
          <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 6 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Category</th>
                  <th>Case</th>
                  <th>HUD Ref</th>
                  <th>Expected</th>
                  <th>Actual</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {visibleCases.map((c) => (
                  <tr key={c.id} className={c.passed ? '' : 'row-highlight'}>
                    <td className="mono" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {c.id}
                    </td>
                    <td>
                      <span className="badge neutral">{categoryLabel(c.category)}</span>
                    </td>
                    <td style={{ fontWeight: 500 }}>{c.name}</td>
                    <td>
                      <span className="badge accent">{c.hudRef}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {c.expected}
                    </td>
                    <td className="mono" style={{ fontSize: 11.5 }}>
                      {c.actual}
                    </td>
                    <td>
                      {c.passed ? (
                        <span className="badge ok">
                          <CheckCircle2 size={11} /> PASS
                        </span>
                      ) : (
                        <span className="badge critical">
                          <XCircle size={11} /> FAIL
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Live-Verified hud==0.6.26 Patch Bundle */}
      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">
            <GitCompare size={16} />
            Live-Verified <code className="mono">hud==0.6.26</code> Patch Bundle ({HUD_PATCHES.length}{' '}
            patches)
          </h2>
          <button
            type="button"
            className="btn primary"
            onClick={() => handleCopy('__all__', COMBINED_PATCH_TEXT)}
          >
            {copiedId === '__all__' ? <Check size={14} /> : <Copy size={14} />}
            {copiedId === '__all__' ? 'Copied all patches' : 'Copy all patches'}
          </button>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {HUD_PATCHES.map((patch) => (
            <div
              key={patch.id}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '12px 14px',
                  background: '#fbfcfd',
                  borderBottom: '1px solid var(--border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span
                      className={`badge ${
                        patch.status === 'NEW_UNREPORTED' ? 'critical' : 'warn'
                      }`}
                    >
                      {patch.status === 'NEW_UNREPORTED' ? 'NEW UNREPORTED' : 'OPEN ISSUE'}
                    </span>
                    <strong style={{ fontSize: 14 }}>{patch.title}</strong>
                    <span className="badge neutral">{patch.hudRef}</span>
                  </div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                    {patch.targetFile}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleCopy(patch.id, patch.diff)}
                >
                  {copiedId === patch.id ? <Check size={13} /> : <Copy size={13} />}
                  {copiedId === patch.id ? 'Copied' : 'Copy patch'}
                </button>
              </div>

              <div style={{ padding: 14 }}>
                <div className="grid-2" style={{ marginBottom: 12 }}>
                  <div className="callout err" style={{ marginBottom: 0 }}>
                    <strong>Unpatched behavior:</strong> {patch.unpatchedBehavior}
                  </div>
                  <div className="callout ok" style={{ marginBottom: 0 }}>
                    <strong>Patched behavior:</strong> {patch.patchedBehavior}
                  </div>
                </div>

                {/* Live Terminal Verification */}
                <div style={{ marginBottom: 12 }}>
                  <div className="field-label" style={{ marginBottom: 5 }}>
                    Live Verification Command (hud==0.6.26)
                  </div>
                  <pre className="code-block" style={{ padding: '7px 10px', marginBottom: 8 }}>
                    $ {patch.liveCommand}
                  </pre>
                  <div className="grid-2" style={{ gap: 10 }}>
                    <div>
                      <div className="field-label" style={{ color: 'var(--err)', marginBottom: 4 }}>
                        Live Output — Unpatched
                      </div>
                      <pre className="code-block" style={{ fontSize: 11, whiteSpace: 'pre-wrap' }}>
                        {patch.liveBefore}
                      </pre>
                    </div>
                    <div>
                      <div className="field-label" style={{ color: 'var(--ok)', marginBottom: 4 }}>
                        Live Output — Patched
                      </div>
                      <pre className="code-block" style={{ fontSize: 11, whiteSpace: 'pre-wrap' }}>
                        {patch.liveAfter}
                      </pre>
                    </div>
                  </div>
                </div>

                {/* Unified Diff */}
                <div>
                  <div className="field-label" style={{ marginBottom: 5 }}>
                    Unified Diff
                  </div>
                  <pre className="code-block" style={{ fontSize: 11.5 }}>
                    {renderUnifiedDiff(patch.diff)}
                  </pre>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
