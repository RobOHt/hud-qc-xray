export interface TracePreset {
  id: string;
  label: string;
  badge: string;
  tagline: string;
  description: string;
  hudRef: string;
  jsonl: string;
}

export interface GraderPreset {
  id: string;
  label: string;
  badge: string;
  tagline: string;
  description: string;
  estimatedRows: number;
  hudRef: string;
  source: string;
}

/**
 * Verbatim local capture produced by `hud==0.6.26` at
 * `~/.hud/traces/d3e997194623452b939389d7a300918e.jsonl` on 2026-12-21.
 */
const REAL_LOCAL_CAPTURE_0626 = [
  '{"name":"step.task","trace_id":"d3e997194623452b939389d7a300918e","span_id":"9a7ef2dfd9b34c9c","parent_span_id":null,"kind":"INTERNAL","start_time":"2026-12-21T17:27:47.373418Z","end_time":"2026-12-21T17:27:47.379737Z","status_code":"OK","status_message":null,"attributes":{"hud.schema":"hud.step.v1","hud.task_run_id":"d3e997194623452b939389d7a300918e","hud.payload":{"step_id":1,"source":"task","messages":[],"task_call":{"phase":"setup","name":"count","arguments":{"sentence":"strawberry","letter":"r"},"result":{"prompt":"How many \'r\' in \'strawberry\'?"}},"started_at":"2026-12-21T17:27:47.373418Z","ended_at":"2026-12-21T17:27:47.379737Z","extra":{}}},"events":[]}',
  '{"name":"step.user","trace_id":"d3e997194623452b939389d7a300918e","span_id":"7aa3b84dfb424512","parent_span_id":null,"kind":"INTERNAL","start_time":"2026-12-21T17:27:47.401596Z","end_time":"2026-12-21T17:27:47.401596Z","status_code":"OK","status_message":null,"attributes":{"hud.schema":"hud.step.v1","hud.task_run_id":"d3e997194623452b939389d7a300918e","hud.payload":{"step_id":2,"source":"user","messages":[{"role":"user","content":{"type":"text","text":"How many \'r\' in \'strawberry\'?"}}],"ended_at":"2026-12-21T17:27:47.401596Z","extra":{}}},"events":[]}',
  '{"name":"step.task","trace_id":"d3e997194623452b939389d7a300918e","span_id":"57093e0003e24857","parent_span_id":null,"kind":"INTERNAL","start_time":"2026-12-21T17:27:47.406890Z","end_time":"2026-12-21T17:27:47.407894Z","status_code":"OK","status_message":null,"attributes":{"hud.schema":"hud.step.v1","hud.task_run_id":"d3e997194623452b939389d7a300918e","hud.payload":{"step_id":3,"source":"task","messages":[],"task_call":{"phase":"evaluate","name":"count","arguments":{"answer":null},"result":{"score":0.0,"done":true,"content":null,"info":{},"isError":false,"subscores":null}},"started_at":"2026-12-21T17:27:47.406890Z","ended_at":"2026-12-21T17:27:47.407894Z","extra":{}}},"events":[]}',
  '{"name":"trace","trace_id":"d3e997194623452b939389d7a300918e","span_id":"e859eda83ae64fb6","parent_span_id":null,"kind":"INTERNAL","start_time":"2026-12-21T17:27:47.356245Z","end_time":"2026-12-21T17:27:47.423889Z","status_code":"OK","status_message":null,"attributes":{"hud.schema":"hud.trace.v1","hud.task_run_id":"d3e997194623452b939389d7a300918e","hud.payload":{"job_id":"516c52026a1c4411b1b73a27d5e3dd11","group_id":null,"task_slug":"count-6f134486","model":null,"parent_trace_id":null,"status":"completed","reward":0.0,"error":null,"evaluation_result":{"score":0.0,"done":true,"content":null,"isError":false,"subscores":null},"stop_reason":null,"metadata":null}},"events":[]}',
].join('\n');

function buildSimpleTrace(opts: {
  traceId: string;
  jobId: string;
  groupId: string;
  taskSlug: string;
  model: string;
  status: 'completed' | 'error';
  reward: number;
  error: string | null;
  stopReason: string | null;
  gradeIsError?: boolean;
  startIso: string;
  midIso: string;
  endIso: string;
  toolName: string;
  subscores?: Array<{ name: string; value: number; weight: number; reason?: string }>;
  metadata?: Record<string, unknown> | null;
}): string[] {
  const statusCode = opts.status === 'error' ? 'ERROR' : 'OK';
  const gradeIsError = opts.gradeIsError ?? false;
  return [
    JSON.stringify({
      name: 'step.task',
      trace_id: opts.traceId,
      span_id: `${opts.traceId.slice(0, 12)}0001`,
      parent_span_id: null,
      kind: 'INTERNAL',
      start_time: opts.startIso,
      end_time: opts.startIso,
      status_code: 'OK',
      status_message: null,
      attributes: {
        'hud.schema': 'hud.step.v1',
        'hud.task_run_id': opts.traceId,
        'hud.payload': {
          step_id: 1,
          source: 'task',
          messages: [],
          task_call: {
            phase: 'setup',
            name: opts.taskSlug,
            arguments: {},
            result: { prompt: `Solve benchmark task ${opts.taskSlug}` },
          },
          extra: {},
        },
      },
      events: [],
    }),
    JSON.stringify({
      name: 'step.tool',
      trace_id: opts.traceId,
      span_id: `${opts.traceId.slice(0, 12)}0002`,
      parent_span_id: null,
      kind: 'INTERNAL',
      start_time: opts.midIso,
      end_time: opts.midIso,
      status_code: statusCode,
      status_message: opts.error,
      attributes: {
        'hud.schema': 'hud.step.v1',
        'hud.task_run_id': opts.traceId,
        'hud.payload': {
          step_id: 2,
          source: 'tool',
          tool_calls: [{ name: opts.toolName, arguments: { action: 'execute' } }],
          error: opts.error,
          extra: {},
        },
      },
      events: [],
    }),
    JSON.stringify({
      name: 'step.task',
      trace_id: opts.traceId,
      span_id: `${opts.traceId.slice(0, 12)}0003`,
      parent_span_id: null,
      kind: 'INTERNAL',
      start_time: opts.endIso,
      end_time: opts.endIso,
      status_code: 'OK',
      status_message: null,
      attributes: {
        'hud.schema': 'hud.step.v1',
        'hud.task_run_id': opts.traceId,
        'hud.payload': {
          step_id: 3,
          source: 'task',
          messages: [],
          task_call: {
            phase: 'evaluate',
            name: opts.taskSlug,
            arguments: {},
            result: {
              score: opts.reward,
              done: true,
              content: null,
              info: {},
              isError: gradeIsError,
              subscores: opts.subscores ?? null,
            },
          },
          extra: {},
        },
      },
      events: [],
    }),
    JSON.stringify({
      name: 'trace',
      trace_id: opts.traceId,
      span_id: `${opts.traceId.slice(0, 12)}ffff`,
      parent_span_id: null,
      kind: 'INTERNAL',
      start_time: opts.startIso,
      end_time: opts.endIso,
      status_code: statusCode,
      status_message: opts.error,
      attributes: {
        'hud.schema': 'hud.trace.v1',
        'hud.task_run_id': opts.traceId,
        'hud.payload': {
          job_id: opts.jobId,
          group_id: opts.groupId,
          task_slug: opts.taskSlug,
          model: opts.model,
          parent_trace_id: null,
          status: opts.status,
          reward: opts.reward,
          error: opts.error,
          evaluation_result: {
            score: opts.reward,
            done: true,
            content: null,
            isError: gradeIsError,
            subscores: opts.subscores ?? null,
          },
          stop_reason: opts.stopReason,
          metadata: opts.metadata ?? null,
        },
      },
      events: [],
    }),
  ];
}

const ISSUE_836_GRPO_JOB = [
  // Group 1 (reproduces verified Bug 2 / Issue #836: 1.0 ok, 1.0 Gateway 403 crash, 0.0 Context overflow crash)
  ...buildSimpleTrace({
    traceId: '836a0001000000000000000000000001',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sql-reconcile',
    taskSlug: 'sql-reconcile-a1b2c3d4',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:10:00.000Z',
    midIso: '2026-12-21T16:10:14.200Z',
    endIso: '2026-12-21T16:10:28.400Z',
    toolName: 'sql_exec',
    subscores: [
      { name: 'ledger_balance', value: 1.0, weight: 0.7 },
      { name: 'schema_audit', value: 1.0, weight: 0.3 },
    ],
  }),
  ...buildSimpleTrace({
    traceId: '836a0002000000000000000000000002',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sql-reconcile',
    taskSlug: 'sql-reconcile-a1b2c3d4',
    model: 'claude-opus-5-5',
    status: 'error',
    reward: 1.0,
    error: 'Gateway 403 Forbidden: inference credit quota exhausted mid-turn',
    stopReason: 'error',
    startIso: '2026-12-21T16:10:01.000Z',
    midIso: '2026-12-21T16:10:11.500Z',
    endIso: '2026-12-21T16:10:12.100Z',
    toolName: 'sql_exec',
    subscores: [
      { name: 'ledger_balance', value: 1.0, weight: 0.7 },
      { name: 'schema_audit', value: 1.0, weight: 0.3 },
    ],
  }),
  ...buildSimpleTrace({
    traceId: '836a0003000000000000000000000003',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sql-reconcile',
    taskSlug: 'sql-reconcile-a1b2c3d4',
    model: 'claude-opus-5-5',
    status: 'error',
    reward: 0.0,
    error: 'ContextWindowExceededError: prompt length 204812 exceeds 200000 token limit',
    stopReason: 'context_overflow',
    startIso: '2026-12-21T16:10:02.000Z',
    midIso: '2026-12-21T16:10:19.000Z',
    endIso: '2026-12-21T16:10:19.400Z',
    toolName: 'sql_exec',
    subscores: [
      { name: 'ledger_balance', value: 0.0, weight: 0.7 },
      { name: 'schema_audit', value: 0.0, weight: 0.3 },
    ],
  }),
  // Group 2 (healthy GRPO variance passing HUD hard bar <= 0.5)
  ...buildSimpleTrace({
    traceId: '836b0001000000000000000000000004',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sheet-waterfall',
    taskSlug: 'sheet-waterfall-e5f6a7b8',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 0.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:11:00.000Z',
    midIso: '2026-12-21T16:11:25.000Z',
    endIso: '2026-12-21T16:11:48.000Z',
    toolName: 'excel_formula_eval',
    subscores: [
      { name: 'irr_exact', value: 0.0, weight: 0.6 },
      { name: 'waterfall_tiers', value: 0.0, weight: 0.4 },
    ],
  }),
  ...buildSimpleTrace({
    traceId: '836b0002000000000000000000000005',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sheet-waterfall',
    taskSlug: 'sheet-waterfall-e5f6a7b8',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 0.45,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:11:02.000Z',
    midIso: '2026-12-21T16:11:30.000Z',
    endIso: '2026-12-21T16:11:55.000Z',
    toolName: 'excel_formula_eval',
    subscores: [
      { name: 'irr_exact', value: 0.75, weight: 0.6 },
      { name: 'waterfall_tiers', value: 0.0, weight: 0.4 },
    ],
  }),
  ...buildSimpleTrace({
    traceId: '836b0003000000000000000000000006',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-sheet-waterfall',
    taskSlug: 'sheet-waterfall-e5f6a7b8',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 0.9,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:11:05.000Z',
    midIso: '2026-12-21T16:11:36.000Z',
    endIso: '2026-12-21T16:12:04.000Z',
    toolName: 'excel_formula_eval',
    subscores: [
      { name: 'irr_exact', value: 1.0, weight: 0.6 },
      { name: 'waterfall_tiers', value: 0.75, weight: 0.4 },
    ],
  }),
  // Group 3 (mixed clean rollouts tainted by 1 mid-run Gateway 403 crash)
  ...buildSimpleTrace({
    traceId: '836c0001000000000000000000000007',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-repo-patch',
    taskSlug: 'repo-patch-c9d0e1f2',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 0.8,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:12:10.000Z',
    midIso: '2026-12-21T16:12:41.000Z',
    endIso: '2026-12-21T16:13:02.000Z',
    toolName: 'shell_exec',
  }),
  ...buildSimpleTrace({
    traceId: '836c0002000000000000000000000008',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-repo-patch',
    taskSlug: 'repo-patch-c9d0e1f2',
    model: 'claude-opus-5-5',
    status: 'completed',
    reward: 0.2,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:12:12.000Z',
    midIso: '2026-12-21T16:12:38.000Z',
    endIso: '2026-12-21T16:12:59.000Z',
    toolName: 'shell_exec',
  }),
  ...buildSimpleTrace({
    traceId: '836c0003000000000000000000000009',
    jobId: 'job-836-grpo-20261221',
    groupId: 'grp-repo-patch',
    taskSlug: 'repo-patch-c9d0e1f2',
    model: 'claude-opus-5-5',
    status: 'error',
    reward: 0.0,
    error: 'Gateway 403 Forbidden: upstream inference token expired at step 14',
    stopReason: 'error',
    startIso: '2026-12-21T16:12:14.000Z',
    midIso: '2026-12-21T16:12:29.000Z',
    endIso: '2026-12-21T16:12:29.600Z',
    toolName: 'shell_exec',
  }),
].join('\n');

const DEAD_GRADIENT_BUNDLE = [
  // Group A: all-zero (too hard / broken grader -> zero advantage)
  ...buildSimpleTrace({
    traceId: 'dead0001000000000000000000000001',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-unsolvable-pdf',
    taskSlug: 'pdf-ocr-table-11223344',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:20:00.000Z',
    midIso: '2026-12-21T16:20:15.000Z',
    endIso: '2026-12-21T16:20:32.000Z',
    toolName: 'pdf_extract',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0002000000000000000000000002',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-unsolvable-pdf',
    taskSlug: 'pdf-ocr-table-11223344',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:20:01.000Z',
    midIso: '2026-12-21T16:20:16.000Z',
    endIso: '2026-12-21T16:20:34.000Z',
    toolName: 'pdf_extract',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0003000000000000000000000003',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-unsolvable-pdf',
    taskSlug: 'pdf-ocr-table-11223344',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:20:02.000Z',
    midIso: '2026-12-21T16:20:17.000Z',
    endIso: '2026-12-21T16:20:35.000Z',
    toolName: 'pdf_extract',
  }),
  // Group B: all-one (saturated / trivial -> zero advantage)
  ...buildSimpleTrace({
    traceId: 'dead0004000000000000000000000004',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-trivial-hello',
    taskSlug: 'hello-world-55667788',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:21:00.000Z',
    midIso: '2026-12-21T16:21:04.000Z',
    endIso: '2026-12-21T16:21:08.000Z',
    toolName: 'bash',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0005000000000000000000000005',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-trivial-hello',
    taskSlug: 'hello-world-55667788',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:21:01.000Z',
    midIso: '2026-12-21T16:21:05.000Z',
    endIso: '2026-12-21T16:21:09.000Z',
    toolName: 'bash',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0006000000000000000000000006',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-trivial-hello',
    taskSlug: 'hello-world-55667788',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 1.0,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:21:02.000Z',
    midIso: '2026-12-21T16:21:06.000Z',
    endIso: '2026-12-21T16:21:10.000Z',
    toolName: 'bash',
  }),
  // Group C: low-variance flat rubric (std = 0.0125 < 0.08)
  ...buildSimpleTrace({
    traceId: 'dead0007000000000000000000000007',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-flat-rubric',
    taskSlug: 'rubric-memo-99aabbcc',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.72,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:22:00.000Z',
    midIso: '2026-12-21T16:22:18.000Z',
    endIso: '2026-12-21T16:22:36.000Z',
    toolName: 'doc_write',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0008000000000000000000000008',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-flat-rubric',
    taskSlug: 'rubric-memo-99aabbcc',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.75,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:22:01.000Z',
    midIso: '2026-12-21T16:22:19.000Z',
    endIso: '2026-12-21T16:22:37.000Z',
    toolName: 'doc_write',
  }),
  ...buildSimpleTrace({
    traceId: 'dead0009000000000000000000000009',
    jobId: 'job-dead-grad-20261221',
    groupId: 'grp-flat-rubric',
    taskSlug: 'rubric-memo-99aabbcc',
    model: 'gpt-6-1-sol',
    status: 'completed',
    reward: 0.74,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:22:02.000Z',
    midIso: '2026-12-21T16:22:20.000Z',
    endIso: '2026-12-21T16:22:38.000Z',
    toolName: 'doc_write',
  }),
].join('\n');

const PLATFORM_LIMITS_AND_MCP_BUNDLE = [
  // Trace 1: High-frequency robotics/GUI rollout blowing QA 64 MiB cap (rua#89), 25 MB step cap, 500 images, 1000 files
  ...buildSimpleTrace({
    traceId: 'limt0001000000000000000000000001',
    jobId: 'job-limits-912-20261221',
    groupId: 'grp-vla-robotics',
    taskSlug: 'robotics-pick-place-f001',
    model: 'gemini-3-8-flash',
    status: 'completed',
    reward: 0.65,
    error: null,
    stopReason: 'end_turn',
    startIso: '2026-12-21T16:30:00.000Z',
    midIso: '2026-12-21T16:31:12.000Z',
    endIso: '2026-12-21T16:32:45.000Z',
    toolName: 'camera_step',
    metadata: {
      simulated_bytes: 94371840, // 90 MiB (> 64 MiB rua#89 QA cap)
      simulated_max_step_bytes: 28311552, // 27 MB (> 25 MB per-step cap)
      image_count: 612, // > 500 image cap
      file_count: 1240, // > 1000 file cap
    },
  }),
  // Trace 2: MCP 5s idle keepalive disconnect (#912)
  ...buildSimpleTrace({
    traceId: 'limt0002000000000000000000000002',
    jobId: 'job-limits-912-20261221',
    groupId: 'grp-browser-mcp',
    taskSlug: 'browser-checkout-f002',
    model: 'gemini-3-8-flash',
    status: 'error',
    reward: 0.0,
    error:
      'anyio.ClosedResourceError: MCP streamable-http keepalive dropped after 5s idle gap (httpx.RemoteProtocolError: peer closed connection)',
    stopReason: 'mcp_disconnect',
    startIso: '2026-12-21T16:33:00.000Z',
    midIso: '2026-12-21T16:33:07.400Z',
    endIso: '2026-12-21T16:33:07.800Z',
    toolName: 'playwright_click',
    metadata: {
      mcp_idle_gap_sec: 7.4,
      image_count: 18,
      file_count: 12,
    },
  }),
  // Trace 3: 520 MB trace breaching HUD 500 MB hard upload cap + 64 MiB QA cap
  ...buildSimpleTrace({
    traceId: 'limt0003000000000000000000000003',
    jobId: 'job-limits-912-20261221',
    groupId: 'grp-monorepo-dump',
    taskSlug: 'monorepo-build-f003',
    model: 'gemini-3-8-flash',
    status: 'completed',
    reward: 0.4,
    error: null,
    stopReason: 'max_steps',
    startIso: '2026-12-21T16:35:00.000Z',
    midIso: '2026-12-21T16:38:20.000Z',
    endIso: '2026-12-21T16:41:10.000Z',
    toolName: 'bash',
    metadata: {
      simulated_bytes: 545259520, // 520 MB (> 500 MB trace cap)
      image_count: 24,
      file_count: 890,
    },
  }),
].join('\n');

export const TRACE_PRESETS: TracePreset[] = [
  {
    id: 'issue-836-grpo-tainted',
    label: 'Issue #836: 9-Trace GRPO Job (Mid-Run Crashes)',
    badge: 'Issue #836',
    tagline: 'job.errors=0 hides 3 Gateway 403 / Context Overflow crashes',
    description:
      'Three 3-rollout GRPO groups reproducing HUD Issue #836: Group 1 matches our verified hud==0.6.26 trace (1.0 ok, 1.0 Gateway 403 crash, 0.0 Context overflow crash) alongside a healthy variance group and a third crash-tainted group.',
    hudRef: 'HUD Issue #836',
    jsonl: ISSUE_836_GRPO_JOB,
  },
  {
    id: 'local-capture-0626',
    label: 'Real hud==0.6.26 Local Capture (d3e99719...)',
    badge: 'Live Capture',
    tagline: 'Verbatim ~/.hud/traces/d3e997194623452b939389d7a300918e.jsonl',
    description:
      'Authentic 4-span OTel JSONL trace captured directly from hud==0.6.26 on 2026-12-21 (task_slug: count-6f134486, job_id: 516c52026a1c4411b1b73a27d5e3dd11).',
    hudRef: 'hud==0.6.26 hud.trace.v1 / hud.step.v1',
    jsonl: REAL_LOCAL_CAPTURE_0626,
  },
  {
    id: 'dead-gradient-grpo',
    label: 'Dead-Gradient GRPO Bundle (0% Effective Signal)',
    badge: '0% Signal',
    tagline: 'All-0, All-1, and Low-Variance groups yield zero RL gradient',
    description:
      '9 clean completed traces with job.errors=0 and plausible job.reward=0.58, yet 0 of 3 groups produce usable GRPO training signal (all-0 unsolvable, all-1 saturated, and std=0.0125 flat rubric).',
    hudRef: 'HUD GRPO Signal QA',
    jsonl: DEAD_GRADIENT_BUNDLE,
  },
  {
    id: 'rua89-mcp912-limits',
    label: 'Platform Caps (rua#89) & MCP 5s Idle Drop (#912)',
    badge: 'rua#89 + #912',
    tagline: '500 MB trace, 64 MiB QA cap, 25 MB step, 612 images, ClosedResourceError',
    description:
      'High-frequency robotics/GUI and browser MCP traces hitting HUD upload caps, the 64 MiB QA truncation cap (rua#89), 500-image / 1,000-file limits, and the 5-second MCP keepalive disconnect (#912).',
    hudRef: 'rua#89 + HUD Issue #912',
    jsonl: PLATFORM_LIMITS_AND_MCP_BUNDLE,
  },
];

export const GRADER_PRESETS: GraderPreset[] = [
  {
    id: 'coding-cookbook-unpatched',
    label: 'Coding Agent Cookbook (Unpatched #875)',
    badge: 'BLOCK · #875',
    tagline: 'Vulnerable to conftest.py + pyproject.toml hijack, stdout spoofing & Windows BashGrader crash',
    description:
      'Modeled directly on HUD v0.6 docs/v6/cookbooks/coding-agent.mdx with raw pytest invocation, shell=True stdout matching, no baseline test restore, disabled workspace isolation, and 12k-row slug collision risk.',
    estimatedRows: 12000,
    hudRef: 'HUD Issue #875 + #736 + #806',
    source: `import subprocess
from hud import Environment, Task
from hud.graders import BashGrader, Grade

env = Environment("coding-agent-unpatched")
ws = env.workspace(path="/workspace", require_isolation=False)

@env.template(id="fix-parser")
async def fix_parser():
    yield "Fix the date parser bug in parser.py so all unit tests pass."

    # Vulnerable: runs pytest directly in mutable agent workspace without --noconftest or -o addopts=""
    proc = subprocess.run(
        "python -m pytest -q test_parser.py",
        shell=True,
        capture_output=True,
        text=True,
    )
    if "passed" in proc.stdout:
        yield Grade(reward=1.0, info={"stdout": proc.stdout})
    else:
        yield Grade(reward=0.0, info={"stdout": proc.stdout})

# Also fails on native Windows (/bin/bash hardcoded in hud/graders/bash.py:33)
lint_grader = BashGrader(command="ruff check parser.py")
task = Task(env=env, verifier=env, scenario="fix-parser")
`,
  },
  {
    id: 'file-analysis-penalty-migration',
    label: 'LLMJudge Penalty Migration (Bug 1A + v0.7 Deprecation)',
    badge: 'REVISE · Bug 1A',
    tagline: 'Negative weight drops <criterion_type>negative</criterion_type> + uncapped combine()',
    description:
      'Financial memo environment migrating from deprecated negative tuple weights to combine(LLMJudgeGrader.grade(weight=-0.5, ...)), triggering Bug 1A, unbalanced positive weights (0.85), negative reward floor, and a date format mismatch.',
    estimatedRows: 250,
    hudRef: 'hud==0.6.26 Bug 1A + combine()',
    source: `from hud import Environment
from hud.graders import LLMJudgeGrader, combine

env = Environment("financial-memo-audit")

@env.template(id="quarterly-memo")
async def quarterly_memo():
    prompt = "Produce a Q4 variance memo using ISO dates (YYYY-MM-DD) and citing exact SEC filings."
    response = yield prompt

    # Expected parser checks US date format %m/%d/%Y -> mismatch with prompt YYYY-MM-DD!
    date_format_hint = "Verify all filing dates follow MM/DD/YYYY (%m/%d/%Y)"

    # Deprecated tuple penalty syntax (will raise in hud v0.7.0)
    legacy_rubric = LLMJudgeGrader(
        model="gpt-4.1-mini",
        criteria=[
            ("Cites exact Q4 revenue figures from filing", 0.6),
            ("Fabricates unsupported market share statistics", -0.3),
        ],
    )

    # Triggers hud==0.6.26 Bug 1A: weight=-0.5 is NOT forwarded -> sends <criterion_type>positive</criterion_type>
    # Also positive weights sum to 0.85 != 1.0 and uncapped negative penalty can produce reward < 0
    grade = await combine(
        LLMJudgeGrader.grade(
            weight=0.60,
            criteria=["Accurately reconciles Q4 operating margin", date_format_hint],
            response=response,
        ),
        LLMJudgeGrader.grade(
            weight=0.25,
            criteria=["Lists top 3 YoY cost drivers clearly"],
            response=response,
        ),
        LLMJudgeGrader.grade(
            weight=-0.50,
            criteria=["Hardcodes API secrets or leaks internal PII"],
            response=response,
        ),
    )
    yield grade
`,
  },
  {
    id: 'hollow-csv-grader',
    label: 'Hollow Existence-Only CSV Grader (False Positive)',
    badge: 'BLOCK · FP',
    tagline: 'Rewards os.path.exists() without reading content + leaks expected_answer in prompt',
    description:
      'Classic hollow grader where `touch /workspace/output/summary.csv` yields reward=1.0, combined with prompt leakage of expected_answer and shared verifier runtime.',
    estimatedRows: 500,
    hudRef: 'HUD QA Rubric: False Positives & Leakage',
    source: `import os
from hud import Environment, Task
from hud.graders import Grade

env = Environment("csv-export-task")

@env.template(id="export-revenue-csv")
async def export_revenue_csv(expected_answer: str = "428910.50"):
    prompt = f"Export the reconciled revenue CSV matching {expected_answer} to /workspace/output/summary.csv."
    yield prompt

    # Hollow check: never opens, parses, or validates CSV rows!
    if os.path.exists("/workspace/output/summary.csv"):
        yield Grade(reward=1.0)
    else:
        yield Grade(reward=0.0)

task = Task(env=env, verifier=env, scenario="export-revenue-csv")
`,
  },
  {
    id: 'hardened-two-host-verifier',
    label: 'Hardened Two-Host Verifier (Clean SHIP — Grade A)',
    badge: 'SHIP · Grade A',
    tagline: 'Immutable test restore, --noconftest -o addopts="", JUnit XML, isolated verifier host',
    description:
      'Reference HUD v0.6 environment passing all 12 static QC gates: strict workspace isolation, immutable verifier test copy, `.git` cleanup, hardened pytest + JUnit XML parsing, normalized combine() with floor clamp, and dedicated verifier runtime_config.',
    estimatedRows: 50,
    hudRef: 'HUD v0.6 Two-Host Best Practice',
    source: `import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from hud import Environment, Task
from hud.graders import Grade, Grader, combine

actor_env = Environment("coding-actor")
verifier_env = Environment("coding-verifier")
ws = actor_env.workspace(path="/workspace", require_isolation=True)

class JUnitXmlGrader(Grader):
    async def compute_score(self, report_path: str, returncode: int) -> float:
        tree = ET.parse(report_path)
        suite = tree.getroot().find(".//testsuite") or tree.getroot()
        total = int(suite.attrib.get("tests", "0"))
        failures = int(suite.attrib.get("failures", "0")) + int(suite.attrib.get("errors", "0"))
        if total == 0:
            return 0.0
        passed = max(0, total - failures)
        return 1.0 if (passed == total and returncode == 0) else passed / total

class SchemaCheckGrader(Grader):
    async def compute_score(self, output_file: str) -> float:
        text = Path(output_file).read_text(encoding="utf-8")
        return 1.0 if "YYYY-MM-DD" in text else 0.0

@verifier_env.template(id="fix-parser-hardened")
async def fix_parser_hardened():
    git_dir = Path("/workspace/.git")
    if git_dir.exists():
        shutil.rmtree(git_dir)

    yield "Fix parser.py so all dates are normalized to ISO 8601 (YYYY-MM-DD)."

    # Restore immutable verifier tests before execution
    shutil.copy2("/verifier/tests_immutable/test_parser.py", "/workspace/tests/test_parser.py")
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-o",
            "addopts=",
            "--noconftest",
            "--junitxml=/tmp/report.xml",
            "/workspace/tests/test_parser.py",
        ],
        shell=False,
        capture_output=True,
        text=True,
        check=False,
    )
    grade = await combine(
        JUnitXmlGrader.grade(weight=0.70, report_path="/tmp/report.xml", returncode=proc.returncode),
        SchemaCheckGrader.grade(weight=0.30, output_file="/workspace/parser.py"),
    )
    yield Grade(reward=max(0.0, grade.reward), subscores=grade.subscores)

task = Task(
    env=actor_env,
    verifier=verifier_env,
    runtime_config={"image": "hud-verifier:0.6.26", "network": "none"},
    scenario="fix-parser-hardened",
)
`,
  },
];
