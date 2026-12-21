import type {
  GrpoGroupStats,
  HudSpan,
  JobXrayReport,
  ParsedTraceSummary,
  TraceLimitWarning,
} from '../types';

export const HUD_PLATFORM_LIMITS = {
  maxTraceBytes: 500 * 1024 * 1024,
  maxStepBytes: 25 * 1024 * 1024,
  maxImages: 500,
  maxFiles: 1000,
  qaReadCapBytes: 64 * 1024 * 1024,
  mcpIdleTimeoutSec: 5,
} as const;

const textEncoder = new TextEncoder();

const MCP_IDLE_ERROR_PATTERN =
  /ClosedResourceError|RemoteProtocolError|keepalive|5s\s*idle|idle\s*timeout|mcp[^\n]{0,100}(?:dropped|closed|disconnected|reset|timeout)/i;

const GENERIC_MCP_CONN_PATTERN =
  /\b(?:mcp|sse|streamable[-_ ]?http|connection\s+(?:dropped|closed|reset)|broken\s+pipe)\b/i;

function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
}

function parseTimestampMs(iso: unknown): number | null {
  if (typeof iso !== 'string' || iso.length === 0) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function countImagesInPayload(node: unknown, seen = new Set<unknown>()): number {
  if (node === null || node === undefined || typeof node !== 'object') {
    return 0;
  }
  if (seen.has(node)) {
    return 0;
  }
  seen.add(node);

  if (Array.isArray(node)) {
    let total = 0;
    for (const item of node) {
      total += countImagesInPayload(item, seen);
    }
    return total;
  }

  const obj = node as Record<string, unknown>;
  const typeVal = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
  const isImageObject =
    typeVal === 'image' ||
    typeVal === 'image_url' ||
    typeVal === 'screenshot' ||
    (typeof obj.image_url === 'string' && obj.image_url.length > 0) ||
    asRecord(obj.image_url) !== null ||
    (typeof obj.screenshot === 'string' && obj.screenshot.length > 0) ||
    asRecord(obj.screenshot) !== null;

  let count = isImageObject ? 1 : 0;
  for (const [key, val] of Object.entries(obj)) {
    if (isImageObject && (key === 'image_url' || key === 'screenshot')) {
      continue;
    }
    if (typeof val === 'object' && val !== null) {
      count += countImagesInPayload(val, seen);
    }
  }
  return count;
}

function countFilesInPayload(payload: Record<string, unknown> | null): number {
  if (!payload) return 0;
  let count = 0;

  const directKeys = ['filetracking', 'file_tracking', 'tracked_files', 'files'];
  for (const key of directKeys) {
    const val = payload[key];
    if (Array.isArray(val)) {
      count += val.length;
    } else if (asRecord(val)) {
      count += Object.keys(val as Record<string, unknown>).length;
    }
  }

  const extra = asRecord(payload.extra);
  if (extra) {
    for (const key of directKeys) {
      const val = extra[key];
      if (Array.isArray(val)) {
        count += val.length;
      } else if (asRecord(val)) {
        count += Object.keys(val as Record<string, unknown>).length;
      }
    }
  }

  return count;
}

function extractSubscores(
  raw: unknown,
): Array<{ name: string; value: number; weight: number; reason?: string }> {
  if (Array.isArray(raw)) {
    const result: Array<{ name: string; value: number; weight: number; reason?: string }> = [];
    for (const item of raw) {
      const rec = asRecord(item);
      if (!rec) continue;
      const name = asString(rec.name) ?? 'subscore';
      const value = asNumber(rec.value) ?? asNumber(rec.score) ?? 0;
      const weight = asNumber(rec.weight) ?? 1;
      const reason = asString(rec.reason);
      result.push(reason ? { name, value, weight, reason } : { name, value, weight });
    }
    return result;
  }

  const map = asRecord(raw);
  if (map) {
    const result: Array<{ name: string; value: number; weight: number; reason?: string }> = [];
    for (const [name, val] of Object.entries(map)) {
      const num = asNumber(val);
      if (num !== null) {
        result.push({ name, value: num, weight: 1 });
      }
    }
    return result;
  }

  return [];
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function populationMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function populationStd(values: number[], mean: number): number {
  if (values.length === 0) return 0;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

interface RawSpanEntry {
  span: HudSpan;
  rawBytes: number;
}

export function parseHudTraceJsonl(jsonlText: string): ParsedTraceSummary[] {
  const lines = jsonlText.split(/\r?\n/);
  const grouped = new Map<string, RawSpanEntry[]>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const obj = asRecord(parsed);
    if (!obj) continue;

    const attributes = asRecord(obj.attributes) ?? {};
    const traceId =
      asString(obj.trace_id) ??
      asString(attributes['hud.task_run_id']) ??
      asString(obj.span_id);
    if (!traceId) continue;

    const span: HudSpan = {
      name: asString(obj.name) ?? 'unknown',
      trace_id: traceId,
      span_id: asString(obj.span_id) ?? 'unknown',
      parent_span_id: asString(obj.parent_span_id),
      kind: asString(obj.kind) ?? undefined,
      start_time: asString(obj.start_time) ?? '',
      end_time: asString(obj.end_time) ?? '',
      status_code: asString(obj.status_code) ?? undefined,
      status_message: asString(obj.status_message),
      attributes: attributes as HudSpan['attributes'],
      events: Array.isArray(obj.events) ? obj.events : undefined,
    };

    const existing = grouped.get(traceId);
    const entry: RawSpanEntry = { span, rawBytes: utf8ByteLength(trimmed) };
    if (existing) {
      existing.push(entry);
    } else {
      grouped.set(traceId, [entry]);
    }
  }

  const summaries: ParsedTraceSummary[] = [];

  for (const [traceId, entries] of grouped.entries()) {
    const spans = entries.map((e) => e.span);
    const rootSpan =
      spans.find(
        (s) => s.name === 'trace' || s.attributes?.['hud.schema'] === 'hud.trace.v1',
      ) ?? null;

    const rootPayload = asRecord(rootSpan?.attributes?.['hud.payload']);
    const rootMetadata = asRecord(rootPayload?.metadata);

    let fallbackTaskName: string | null = null;
    let fallbackEvalResult: Record<string, unknown> | null = null;
    let fallbackError: string | null = null;

    let stepCount = 0;
    let toolCallCount = 0;
    let payloadImageCount = 0;
    let payloadFileCount = 0;
    let maxMetaImageCount = 0;
    let maxMetaFileCount = 0;
    let sumRawBytes = 0;
    let maxStepBytes = 0;
    let simulatedTotalBytes = 0;
    let simulatedMaxStepBytes = 0;

    let minStartMs = Number.POSITIVE_INFINITY;
    let maxEndMs = Number.NEGATIVE_INFINITY;
    let hasMcpIdleDrop = false;
    let hasGenericMcpError = false;
    const stepTimestamps: Array<{ start: number; end: number }> = [];

    const checkErrorTextForMcp = (text: string | null): void => {
      if (!text) return;
      if (MCP_IDLE_ERROR_PATTERN.test(text)) {
        hasMcpIdleDrop = true;
      } else if (GENERIC_MCP_CONN_PATTERN.test(text)) {
        hasGenericMcpError = true;
      }
    };

    if (rootMetadata) {
      const metaImages = asNumber(rootMetadata.image_count);
      if (metaImages !== null) maxMetaImageCount = Math.max(maxMetaImageCount, metaImages);
      const metaFiles = asNumber(rootMetadata.file_count);
      if (metaFiles !== null) maxMetaFileCount = Math.max(maxMetaFileCount, metaFiles);
      const simBytes = asNumber(rootMetadata.simulated_bytes);
      if (simBytes !== null) simulatedTotalBytes = Math.max(simulatedTotalBytes, simBytes);
      const simStepBytes = asNumber(rootMetadata.simulated_max_step_bytes);
      if (simStepBytes !== null) {
        simulatedMaxStepBytes = Math.max(simulatedMaxStepBytes, simStepBytes);
      }
      const idleGapSec = asNumber(rootMetadata.mcp_idle_gap_sec);
      if (idleGapSec !== null && idleGapSec >= HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec) {
        hasMcpIdleDrop = true;
      }
    }

    for (const { span, rawBytes } of entries) {
      sumRawBytes += rawBytes;

      const startMs = parseTimestampMs(span.start_time);
      const endMs = parseTimestampMs(span.end_time);
      if (startMs !== null) minStartMs = Math.min(minStartMs, startMs);
      if (endMs !== null) maxEndMs = Math.max(maxEndMs, endMs);

      const payload = asRecord(span.attributes?.['hud.payload']);
      const spanMeta = asRecord(payload?.metadata) ?? asRecord(payload?.extra);

      const simSpanBytes =
        asNumber(spanMeta?.simulated_bytes) ?? asNumber(payload?.simulated_bytes) ?? 0;
      const effectiveSpanBytes = Math.max(rawBytes, simSpanBytes);

      if (span.name.startsWith('step.')) {
        stepCount += 1;
        if (effectiveSpanBytes > maxStepBytes) {
          maxStepBytes = effectiveSpanBytes;
        }
        if (startMs !== null && endMs !== null) {
          stepTimestamps.push({ start: startMs, end: endMs });
        }
      }

      const taskCall = asRecord(payload?.task_call);
      const toolCalls = Array.isArray(payload?.tool_calls) ? payload.tool_calls : null;
      const toolCall = asRecord(payload?.tool_call);

      if (span.name === 'step.tool') {
        toolCallCount += toolCalls && toolCalls.length > 0 ? toolCalls.length : 1;
      } else if (toolCalls && toolCalls.length > 0) {
        toolCallCount += toolCalls.length;
      } else if (toolCall || taskCall) {
        toolCallCount += 1;
      }

      if (taskCall) {
        const callName = asString(taskCall.name);
        if (!fallbackTaskName && callName) {
          fallbackTaskName = callName;
        }
        if (taskCall.phase === 'evaluate') {
          const resultRec = asRecord(taskCall.result);
          if (resultRec) {
            fallbackEvalResult = resultRec;
          }
        }
      }

      if (payload) {
        payloadImageCount += countImagesInPayload(payload);
        payloadFileCount += countFilesInPayload(payload);

        const spanMetaImages = asNumber(spanMeta?.image_count) ?? asNumber(payload.image_count);
        if (spanMetaImages !== null) {
          maxMetaImageCount = Math.max(maxMetaImageCount, spanMetaImages);
        }
        const spanMetaFiles = asNumber(spanMeta?.file_count) ?? asNumber(payload.file_count);
        if (spanMetaFiles !== null) {
          maxMetaFileCount = Math.max(maxMetaFileCount, spanMetaFiles);
        }

        const payloadErr = asString(payload.error);
        if (payloadErr) {
          if (!fallbackError) fallbackError = payloadErr;
          checkErrorTextForMcp(payloadErr);
        }
        checkErrorTextForMcp(asString(payload.stop_reason));
      }

      if (span.status_message) {
        if (!fallbackError && span.status_code === 'ERROR') {
          fallbackError = span.status_message;
        }
        checkErrorTextForMcp(span.status_message);
      }

      if (Array.isArray(span.events)) {
        for (const ev of span.events) {
          const evRec = asRecord(ev);
          if (!evRec) continue;
          checkErrorTextForMcp(asString(evRec.name));
          checkErrorTextForMcp(asString(evRec.message));
          const evAttrs = asRecord(evRec.attributes);
          if (evAttrs) {
            checkErrorTextForMcp(asString(evAttrs['exception.message']));
            checkErrorTextForMcp(asString(evAttrs['exception.type']));
          }
        }
      }
    }

    if (!hasMcpIdleDrop && hasGenericMcpError && stepTimestamps.length >= 2) {
      stepTimestamps.sort((a, b) => a.start - b.start);
      for (let i = 1; i < stepTimestamps.length; i += 1) {
        const gapMs = stepTimestamps[i].start - stepTimestamps[i - 1].end;
        if (gapMs >= HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec * 1000) {
          hasMcpIdleDrop = true;
          break;
        }
      }
    }

    const evalResult =
      asRecord(rootPayload?.evaluation_result) ?? fallbackEvalResult ?? null;
    const jobId = asString(rootPayload?.job_id);
    const groupId = asString(rootPayload?.group_id);
    const taskSlug =
      asString(rootPayload?.task_slug) ?? fallbackTaskName ?? traceId.slice(0, 12);
    const model = asString(rootPayload?.model);
    const error =
      asString(rootPayload?.error) ??
      (rootSpan?.status_code === 'ERROR' ? rootSpan.status_message ?? null : null) ??
      (rootSpan ? null : fallbackError);
    const stopReason = asString(rootPayload?.stop_reason);
    const status =
      asString(rootPayload?.status) ??
      (rootSpan?.status_code === 'ERROR' || Boolean(error) ? 'error' : 'completed');

    checkErrorTextForMcp(error);
    checkErrorTextForMcp(stopReason);

    const reward =
      asNumber(rootPayload?.reward) ?? asNumber(evalResult?.score) ?? 0;

    const isError =
      status === 'error' ||
      Boolean(error) ||
      rootSpan?.status_code === 'ERROR';
    const gradeIsError = Boolean(evalResult?.isError ?? evalResult?.is_error);
    const failedMidRun = isError && !gradeIsError;

    const imageCount = Math.max(payloadImageCount, maxMetaImageCount);
    const fileCount = Math.max(payloadFileCount, maxMetaFileCount);
    const totalBytes = Math.max(sumRawBytes, simulatedTotalBytes);
    const effectiveMaxStepBytes = Math.max(maxStepBytes, simulatedMaxStepBytes);
    const durationMs =
      Number.isFinite(minStartMs) && Number.isFinite(maxEndMs) && maxEndMs >= minStartMs
        ? Math.round(maxEndMs - minStartMs)
        : 0;

    const subscores = extractSubscores(evalResult?.subscores);

    const warnings: TraceLimitWarning[] = [];

    if (totalBytes > HUD_PLATFORM_LIMITS.maxTraceBytes) {
      warnings.push({
        code: 'HUD_MAX_TRACE_BYTES',
        severity: 'critical',
        message: `Trace ${traceId.slice(0, 8)} exceeds HUD 500 MB upload cap (${formatMB(totalBytes)}). Telemetry upload will be rejected or dropped.`,
        metric: formatMB(totalBytes),
        limit: '500.0 MB',
      });
    }

    if (totalBytes > HUD_PLATFORM_LIMITS.qaReadCapBytes) {
      warnings.push({
        code: 'HUD_QA_READ_CAP',
        severity: 'high',
        message: `Trace ${traceId.slice(0, 8)} exceeds 64 MiB QA read cap (rua#89: ${formatMiB(totalBytes)}). Automated QA inspection will truncate spans.`,
        metric: formatMiB(totalBytes),
        limit: '64.0 MiB',
      });
    }

    if (effectiveMaxStepBytes > HUD_PLATFORM_LIMITS.maxStepBytes) {
      warnings.push({
        code: 'HUD_MAX_STEP_BYTES',
        severity: 'critical',
        message: `Single step in trace ${traceId.slice(0, 8)} exceeds HUD 25 MB per-step payload cap (${formatMB(effectiveMaxStepBytes)}).`,
        metric: formatMB(effectiveMaxStepBytes),
        limit: '25.0 MB',
      });
    }

    if (imageCount > HUD_PLATFORM_LIMITS.maxImages) {
      warnings.push({
        code: 'HUD_MAX_IMAGES',
        severity: 'high',
        message: `Trace ${traceId.slice(0, 8)} carries ${imageCount} images, exceeding HUD's 500-image per-trace cap.`,
        metric: `${imageCount} images`,
        limit: '500 images',
      });
    }

    if (fileCount > HUD_PLATFORM_LIMITS.maxFiles) {
      warnings.push({
        code: 'HUD_MAX_FILES',
        severity: 'high',
        message: `Trace ${traceId.slice(0, 8)} tracks ${fileCount} files, exceeding HUD's 1,000-file cap.`,
        metric: `${fileCount} files`,
        limit: '1,000 files',
      });
    }

    if (hasMcpIdleDrop) {
      warnings.push({
        code: 'HUD_MCP_IDLE_DROP',
        severity: 'high',
        message: `Trace ${traceId.slice(0, 8)} hit an MCP connection drop / 5s idle keepalive disconnect (HUD Issue #912).`,
        metric: 'ClosedResource / >=5s idle',
        limit: `${HUD_PLATFORM_LIMITS.mcpIdleTimeoutSec}s idle timeout`,
      });
    }

    summaries.push({
      traceId,
      jobId,
      groupId,
      taskSlug,
      model,
      status,
      reward,
      error,
      stopReason,
      isError,
      gradeIsError,
      failedMidRun,
      stepCount,
      toolCallCount,
      imageCount,
      fileCount,
      totalBytes,
      maxStepBytes: effectiveMaxStepBytes,
      durationMs,
      hasMcpIdleDrop,
      subscores,
      spans,
      warnings,
    });
  }

  return summaries;
}

export function analyzeJobTraces(traces: ParsedTraceSummary[]): JobXrayReport {
  const totalTraces = traces.length;
  const gradeErrorCount = traces.filter((t) => t.gradeIsError).length;
  const reportedJobErrorsCount = gradeErrorCount;
  const failedMidRunCount = traces.filter((t) => t.failedMidRun).length;
  const cleanTraces = traces.filter((t) => !t.isError && !t.gradeIsError);
  const completedCount = cleanTraces.length;

  const nonGradeErrorTraces = traces.filter((t) => !t.gradeIsError);
  const reportedJobReward =
    nonGradeErrorTraces.length > 0
      ? populationMean(nonGradeErrorTraces.map((t) => t.reward))
      : 0;

  const cleanJobReward =
    cleanTraces.length > 0
      ? populationMean(cleanTraces.map((t) => t.reward))
      : null;

  const rewardBiasDelta =
    cleanJobReward !== null ? reportedJobReward - cleanJobReward : 0;

  const groupMap = new Map<string, ParsedTraceSummary[]>();
  for (const trace of traces) {
    const key = trace.groupId || trace.taskSlug;
    const list = groupMap.get(key);
    if (list) {
      list.push(trace);
    } else {
      groupMap.set(key, [trace]);
    }
  }

  const groups: GrpoGroupStats[] = [];

  for (const [groupKey, groupTraces] of groupMap.entries()) {
    const first = groupTraces[0];
    const totalRollouts = groupTraces.length;
    const groupFailedMidRun = groupTraces.filter((t) => t.failedMidRun).length;
    const groupGradeErrors = groupTraces.filter((t) => t.gradeIsError).length;
    const groupClean = groupTraces.filter((t) => !t.isError && !t.gradeIsError);
    const groupRawPool = groupTraces.filter((t) => !t.gradeIsError);

    const rawRewards = (groupRawPool.length > 0 ? groupRawPool : groupTraces).map(
      (t) => t.reward,
    );
    const rawMean = populationMean(rawRewards);
    const rawStd = populationStd(rawRewards, rawMean);

    const cleanRewards = groupClean.map((t) => t.reward);
    const cleanMean = cleanRewards.length > 0 ? populationMean(cleanRewards) : null;
    const cleanStd =
      cleanMean !== null ? populationStd(cleanRewards, cleanMean) : null;

    const effectiveMean = cleanMean ?? rawMean;
    const passesHardBar = effectiveMean <= 0.5 && effectiveMean > 0;

    let signalStatus: GrpoGroupStats['signalStatus'];
    if (groupFailedMidRun > 0) {
      signalStatus = 'crash_tainted';
    } else if (cleanRewards.length > 0 && cleanRewards.every((r) => r <= 0)) {
      signalStatus = 'dead_all_zero';
    } else if (cleanRewards.length > 0 && cleanRewards.every((r) => r >= 1)) {
      signalStatus = 'dead_all_one';
    } else if (cleanStd !== null && cleanStd < 0.08) {
      signalStatus = 'low_variance';
    } else if (cleanRewards.length === 0) {
      if (rawRewards.every((r) => r <= 0)) {
        signalStatus = 'dead_all_zero';
      } else if (rawRewards.every((r) => r >= 1)) {
        signalStatus = 'dead_all_one';
      } else if (rawStd < 0.08) {
        signalStatus = 'low_variance';
      } else {
        signalStatus = 'healthy_gradient';
      }
    } else {
      signalStatus = 'healthy_gradient';
    }

    const advantages = groupTraces.map((trace) => {
      const isClean = !trace.isError && !trace.gradeIsError;
      const rawAdvantage =
        rawStd > 1e-9 ? (trace.reward - rawMean) / rawStd : 0;
      const cleanAdvantage =
        isClean && cleanMean !== null && cleanStd !== null
          ? cleanStd > 1e-9
            ? (trace.reward - cleanMean) / cleanStd
            : 0
          : null;

      return {
        traceId: trace.traceId,
        reward: trace.reward,
        failedMidRun: trace.failedMidRun,
        rawAdvantage,
        cleanAdvantage,
      };
    });

    groups.push({
      groupKey,
      taskSlug: first.taskSlug,
      groupId: first.groupId,
      totalRollouts,
      cleanRollouts: groupClean.length,
      failedMidRunCount: groupFailedMidRun,
      gradeErrorCount: groupGradeErrors,
      rawMean,
      cleanMean,
      rawStd,
      cleanStd,
      signalStatus,
      passesHardBar,
      advantages,
    });
  }

  const effectiveSignalRatio =
    groups.length > 0
      ? groups.filter((g) => g.signalStatus === 'healthy_gradient').length /
        groups.length
      : 0;

  const warnings: TraceLimitWarning[] = [];

  if (failedMidRunCount > 0) {
    warnings.push({
      code: 'HUD_ISSUE_836_SILENT_CRASH',
      severity: 'critical',
      message: `${failedMidRunCount} of ${totalTraces} traces crashed mid-run with gradeIsError=false. HUD v0.6 reports job.errors=${reportedJobErrorsCount} and includes crashed traces in job.reward (${reportedJobReward.toFixed(4)} vs clean ${cleanJobReward !== null ? cleanJobReward.toFixed(4) : 'N/A'}).`,
      metric: `${failedMidRunCount} silent mid-run crashes`,
      limit: '0 mid-run crashes in GRPO reward pool',
    });
  }

  for (const trace of traces) {
    warnings.push(...trace.warnings);
  }

  return {
    totalTraces,
    completedCount,
    failedMidRunCount,
    gradeErrorCount,
    reportedJobReward,
    reportedJobErrorsCount,
    cleanJobReward,
    rewardBiasDelta,
    effectiveSignalRatio,
    groups,
    traces,
    warnings,
  };
}
