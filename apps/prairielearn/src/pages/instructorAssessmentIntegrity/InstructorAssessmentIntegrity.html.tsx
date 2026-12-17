import { type UIEvent, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Offcanvas, Tab, Tabs } from 'react-bootstrap';

import { run } from '@prairielearn/run';
import { OverlayTrigger } from '@prairielearn/ui';

import type {
  AssessmentCleanCodeKudosRow,
  AssessmentQuestionOption,
  ErrorHeatmapRow,
  IntegrityAuditLogRow,
  IntegrityRunTriggerSource,
  MassConvergenceAlert,
  PatientZeroInfo,
  QuestionReferenceRow,
  RepeatPairRow,
  SignalReviewStatus,
  SimilarityPairRow,
  StrategyCluster,
  StrugglingStudentRow,
  StudentSignalRow,
  SubmissionHourTimelineRow,
  TestCaseBreakdownRow,
  WhitelistedPairRow,
} from '../../lib/assessment-integrity.js';
import { buildDeterministicBlindMap } from '../../lib/integrity-blind.shared.js';
import {
  type CollusionRoleEvidence,
  type PairRenameEvidence,
  formatCollusionTimeGapFa,
} from '../../lib/integrity/collusion-heuristics.js';
import { formatCraftReasonForStaff } from '../../lib/integrity/craft-eligibility.js';
import { computeInlineCharDiff, computeLineDiff } from '../../lib/integrity/line-diff.js';
import type {
  AuthenticityAxis,
  NextBestAction,
  ScoreFactor,
  ScoringPreset,
} from '../../lib/integrity/scoring.js';
import {
  type StaffMatchedPeerInput,
  buildStaffCaseSummary,
} from '../../lib/integrity/staff-summary.js';
import {
  type QuestionConstructOverridesMap,
  SYLLABUS_CONSTRUCT_LABELS,
  SYLLABUS_CONSTRUCT_OPTIONS,
  SYLLABUS_STAGE_PRESETS,
} from '../../lib/integrity/syllabus-constructs.js';

const LARGE_JUMP_CHARS = 80;

const SIGNAL_REVIEW_LABELS: Record<SignalReviewStatus, { label: string; bg: string }> = {
  unreviewed: { label: 'بررسی‌نشده', bg: 'secondary' },
  oral_invited: { label: 'دعوت به دفاع', bg: 'info' },
  suspicious: { label: 'مشکوک', bg: 'warning' },
  confirmed: { label: 'تخلف تأییدشده', bg: 'danger' },
  cleared: { label: 'تبرئه‌شده', bg: 'success' },
};

const DATA_COVERAGE_LABELS: Record<StudentSignalRow['data_coverage'], string> = {
  full: 'پوشش داده کامل',
  partial: 'پوشش داده جزئی',
  code_only: 'فقط کد (بدون تله‌متری)',
};

interface ReferenceDiffResponse {
  submission_id: string;
  qid: string;
  question_title: string | null;
  user_id: string;
  uid: string;
  user_name: string | null;
  file_name: string;
  student_code: string;
  student_files?: { name: string; code: string }[];
  references: {
    label: string;
    kind: 'solution' | 'ai_canary';
    file_name: string;
    code: string;
    ast_similarity: number;
    containment: number;
    shared_fp_count: number;
    identifier_jaccard: number;
    shared_identifiers: string[];
    matched_lines: {
      student: number[];
      reference: number[];
      by_file?: Record<string, number[]>;
    };
  }[];
}

interface ClusterTimelineResponse {
  question_id: string;
  qid: string;
  question_title: string | null;
  cluster_id: number;
  pairs: {
    id: string;
    user_id_a: string;
    uid_a: string;
    name_a: string | null;
    user_id_b: string;
    uid_b: string;
    name_b: string | null;
    ast_similarity: number;
    containment: number;
    review_status: SimilarityPairRow['review_status'];
  }[];
  members: {
    user_id: string;
    uid: string;
    name: string | null;
    submission_id: string;
    submitted_at: string;
    workspace_id: string | null;
    snapshots: {
      id: string;
      workspace_version: number;
      file_name: string;
      char_count: number;
      char_delta: number;
      trigger_source: string;
      created_at: string;
    }[];
    paste_events: {
      id: string;
      source_area: string;
      pasted_chars: number;
      created_at: string;
    }[];
  }[];
}

interface OralDefenseResponse {
  submission_id: string;
  user_id?: string;
  qid: string;
  uid: string;
  user_name: string | null;
  questions: {
    file_name?: string;
    line: number;
    snippet?: string;
    question: string;
    expected_answer?: string;
  }[];
}

interface WatermarkUser {
  id: string;
  uid: string;
  name: string | null;
}

interface LatestRunInfo {
  id: string;
  trigger_source?: IntegrityRunTriggerSource;
  threshold_pct: number;
  summary_json: Record<string, unknown>;
  created_at: string;
  completed_at?: string | null;
}

const TRIGGER_SOURCE_LABELS: Record<IntegrityRunTriggerSource, string> = {
  manual: 'اجرای دستی',
  auto_cron: 'تحلیل خودکار',
  post_deadline: 'تحلیل نهایی پس از مهلت',
  debounce: 'تحلیل خودکار پس از ارسال',
};

interface ActiveRunInfo {
  id: string;
  status: 'running' | 'failed';
  summary_json: Record<string, unknown>;
  created_at: string;
}

interface PairDiffResponse {
  id: string;
  user_id_a: string;
  user_id_b: string;
  ast_similarity: number;
  containment: number;
  shared_fp_count?: number;
  is_suppressed?: boolean;
  matched_lines: {
    a: number[];
    b: number[];
    by_file?: { a: Record<string, number[]>; b: Record<string, number[]> };
    rename_evidence?: PairRenameEvidence;
  };
  review_status: 'unreviewed' | 'suspicious' | 'confirmed' | 'cleared';
  review_stale: boolean;
  reviewer_notes: string | null;
  qid: string;
  question_title: string | null;
  uid_a: string;
  name_a: string | null;
  uid_b: string;
  name_b: string | null;
  submitted_at_a: string;
  submitted_at_b: string;
  file_name_a: string;
  code_a: string;
  file_name_b: string;
  code_b: string;
  files_a?: { name: string; code: string }[];
  files_b?: { name: string; code: string }[];
}

interface ReplaySubmissionItem {
  id: string;
  score: number | null;
  gradable: boolean;
  submitted_at: string;
  error_summary: string;
  matched_snapshot_id: string | null;
  is_first_pass: boolean;
}

interface ReplayPasteVerdictItem {
  id: string;
  pasted_chars: number;
  effective_external_chars: number;
  created_at: string;
  source_area: string;
  status: 'verified_external' | 'self_move_or_duplicate' | 'no_file_effect' | 'unverified_partial';
  window_novel_chars: number;
  window_net_char_delta: number;
  matched_snapshot_id: string | null;
  added_preview: string | null;
}

interface ReplaySessionItem {
  session_index: number;
  start_at: string;
  end_at: string;
  duration_sec: number;
  snapshot_count: number;
  verified_paste_count: number;
  verified_paste_chars: number;
  reclassified_paste_count: number;
  submit_count: number;
  best_score: number | null;
}

interface ReplayResponse {
  snapshots: {
    id: string;
    workspace_version: number;
    file_name: string;
    content_text: string;
    char_count: number;
    line_count: number;
    char_delta: number;
    line_delta: number;
    is_submit: boolean;
    trigger_source: string;
    created_at: string;
  }[];
  telemetry: {
    id: string;
    event_type: string;
    source_area: string;
    pasted_chars: number;
    pasted_lines: number;
    typed_chars: number;
    active_seconds: number;
    created_at: string;
  }[];
  submissions?: ReplaySubmissionItem[];
  paste_verdicts?: ReplayPasteVerdictItem[];
  sessions?: ReplaySessionItem[];
  foreign_identifier_hints?: { identifier: string; kind: string; detail_fa: string }[];
  process_summary?: {
    primary_file: string;
    first_pass_at: string | null;
    monotonic_ratio: number;
    monotonic_transitions: number;
    structural_backtracks: number;
    major_deletes: number;
    syntax_debug_mismatch: boolean;
    syntax_repair_seconds: number;
    verified_pre_pass_paste: number;
    verified_post_pass_paste: number;
    reclassified_self_paste: number;
    story_lines_fa: string[];
  };
}

const REVIEW_LABELS: Record<
  SimilarityPairRow['review_status'],
  { label: string; variant: string }
> = {
  unreviewed: { label: 'بررسی‌نشده', variant: 'secondary' },
  suspicious: { label: 'مشکوک', variant: 'warning' },
  confirmed: { label: 'تأیید تقلب', variant: 'danger' },
  cleared: { label: 'سالم (مثبت کاذب)', variant: 'success' },
};

function formatDuration(sec: number | null): string {
  if (sec == null || sec < 0) return '—';
  if (sec < 60) return `${sec} ثانیه`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${mins} دقیقه و ${rem} ثانیه` : `${mins} دقیقه`;
}

function RiskBadge({ score }: { score: number }) {
  const variant = score >= 65 ? 'danger' : score >= 35 ? 'warning' : 'success';
  const textClass = variant === 'warning' ? 'text-dark' : '';
  return (
    <Badge bg={variant} className={textClass}>
      <span dir="ltr">{score} / 100</span>
    </Badge>
  );
}

function CodeLinesView({
  code,
  highlightedLines,
  prevCode,
  otherCode,
  scrollRef,
  onScroll,
}: {
  code: string;
  highlightedLines: number[];
  prevCode?: string;
  otherCode?: string;
  scrollRef?: React.RefObject<HTMLPreElement | null>;
  onScroll?: (e: UIEvent<HTMLPreElement>) => void;
}) {
  if (prevCode != null) {
    const diffLines = computeLineDiff(prevCode, code);
    // Pair 1-to-1 removed+added hunks of identical length to show inline character modifications.
    const inlineByIdx = run(() => {
      const map = new Map<number, { segs: { text: string; changed: boolean; offset: number }[] }>();
      let idx = 0;
      while (idx < diffLines.length) {
        if (diffLines[idx].kind !== 'removed') {
          idx += 1;
          continue;
        }
        const remStart = idx;
        while (idx < diffLines.length && diffLines[idx].kind === 'removed') idx += 1;
        const addStart = idx;
        while (idx < diffLines.length && diffLines[idx].kind === 'added') idx += 1;
        const pairCount = Math.min(addStart - remStart, idx - addStart);
        for (let k = 0; k < pairCount; k += 1) {
          const inline = computeInlineCharDiff(
            diffLines[remStart + k].text,
            diffLines[addStart + k].text,
          );
          if (inline) {
            map.set(remStart + k, { segs: inline.oldSegs });
            map.set(addStart + k, { segs: inline.newSegs });
          }
        }
      }
      return map;
    });

    return (
      <pre
        ref={scrollRef}
        className="border rounded p-2 mb-0 bg-body-tertiary font-monospace small overflow-auto"
        dir="ltr"
        style={{ maxHeight: '440px', textAlign: 'left' }}
        onScroll={onScroll}
      >
        {diffLines.map((d, dIdx) => {
          const isMoved = d.kind === 'moved_from' || d.kind === 'moved_to';
          const bgColor =
            d.kind === 'added'
              ? 'rgba(25, 135, 84, 0.20)'
              : d.kind === 'removed'
                ? 'rgba(220, 53, 69, 0.18)'
                : isMoved
                  ? 'rgba(111, 66, 193, 0.16)'
                  : undefined;
          const prefix =
            d.kind === 'added' ? '+' : d.kind === 'removed' ? '-' : isMoved ? '↕' : ' ';
          const lineLabel = d.newLineNo ?? d.oldLineNo ?? '';
          const rowKey = `${d.kind}-${d.oldLineNo ?? 'x'}-${d.newLineNo ?? 'x'}-${dIdx}`;
          const inlineInfo = inlineByIdx.get(dIdx);
          return (
            <div
              key={rowKey}
              title={isMoved ? 'جابه‌جایی خط (کد خود دانشجو)' : undefined}
              style={{
                backgroundColor: bgColor,
                padding: '0 4px',
              }}
            >
              <span
                className="text-muted me-2 user-select-none"
                style={{ minWidth: '2.2rem', display: 'inline-block' }}
              >
                {lineLabel}
              </span>
              <span
                className={
                  d.kind === 'added'
                    ? 'text-success fw-bold me-1 user-select-none'
                    : d.kind === 'removed'
                      ? 'text-danger fw-bold me-1 user-select-none'
                      : isMoved
                        ? 'fw-bold me-1 user-select-none'
                        : 'text-muted me-1 user-select-none'
                }
                style={isMoved ? { color: '#a370f7' } : undefined}
              >
                {prefix}
              </span>
              {inlineInfo ? (
                <span>
                  {inlineInfo.segs.map((seg) =>
                    seg.changed ? (
                      <span
                        key={`${rowKey}-s-${seg.offset}`}
                        style={{
                          backgroundColor:
                            d.kind === 'added'
                              ? 'rgba(25, 135, 84, 0.45)'
                              : 'rgba(220, 53, 69, 0.42)',
                          borderRadius: '2px',
                        }}
                      >
                        {seg.text}
                      </span>
                    ) : (
                      <span key={`${rowKey}-s-${seg.offset}`}>{seg.text}</span>
                    ),
                  )}
                </span>
              ) : (
                <span>{d.text || ' '}</span>
              )}
            </div>
          );
        })}
      </pre>
    );
  }

  const highlightSet = new Set(highlightedLines);
  const lines = code.split(/\r\n|\r|\n/);
  const otherNormalized = run(() => {
    if (otherCode == null) return null;
    const set = new Set<string>();
    for (const ln of otherCode.split(/\r\n|\r|\n/)) {
      const trimmed = ln.trim();
      if (trimmed.length > 0) set.add(trimmed);
    }
    return set;
  });

  return (
    <pre
      ref={scrollRef}
      className="border rounded p-2 mb-0 bg-body-tertiary font-monospace small overflow-auto"
      dir="ltr"
      style={{ maxHeight: '440px', textAlign: 'left' }}
      onScroll={onScroll}
    >
      {lines.map((line, idx) => {
        const lineNo = idx + 1;
        const isMatched = highlightSet.has(lineNo);
        const trimmed = line.trim();
        const isUnique =
          otherNormalized != null &&
          !isMatched &&
          trimmed.length > 0 &&
          !otherNormalized.has(trimmed);
        const isLiteralShared =
          otherNormalized != null &&
          !isMatched &&
          trimmed.length > 0 &&
          otherNormalized.has(trimmed);
        const bgColor = isMatched
          ? 'rgba(255, 193, 7, 0.28)'
          : isUnique
            ? 'rgba(13, 110, 253, 0.14)'
            : isLiteralShared
              ? 'rgba(108, 117, 125, 0.12)'
              : undefined;
        return (
          <div
            key={lineNo}
            style={{
              backgroundColor: bgColor,
              padding: '0 4px',
            }}
          >
            <span
              className="text-muted me-2 user-select-none"
              style={{ minWidth: '2.2rem', display: 'inline-block' }}
            >
              {lineNo}
            </span>
            <span>{line || ' '}</span>
          </div>
        );
      })}
    </pre>
  );
}

function ReplaySparkline({
  snapshots,
  pasteEvents,
  pasteVerdicts,
  submissions,
  activeIndex,
  scaleMode,
  onToggleScale,
  onSelect,
}: {
  snapshots: ReplayResponse['snapshots'];
  pasteEvents: ReplayResponse['telemetry'];
  pasteVerdicts?: ReplayPasteVerdictItem[];
  submissions?: ReplaySubmissionItem[];
  activeIndex: number;
  scaleMode: 'step' | 'time';
  onToggleScale: (next: 'step' | 'time') => void;
  onSelect: (index: number) => void;
}) {
  if (snapshots.length === 0) return null;
  const width = 640;
  const height = 100;
  const padX = 16;
  const padY = 16;
  const maxChars = Math.max(1, ...snapshots.map((s) => s.char_count));
  const GAP_COMPRESS_MS = 15 * 60_000;

  const times = snapshots.map((s) => new Date(s.created_at).getTime());

  // In 'time' mode, compress long multi-hour/multi-day idle breaks so coding sessions stay readable.
  const compressedTimes = run(() => {
    const out: number[] = [0];
    const gapBreaks: { prevIdx: number; nextIdx: number; gapLabel: string }[] = [];
    for (let i = 1; i < times.length; i += 1) {
      const rawDt = Math.max(0, times[i] - times[i - 1]);
      if (rawDt > GAP_COMPRESS_MS) {
        out.push(out[i - 1] + 90_000);
        gapBreaks.push({
          prevIdx: i - 1,
          nextIdx: i,
          gapLabel: formatCollusionTimeGapFa(Math.round(rawDt / 1000)),
        });
      } else {
        out.push(out[i - 1] + Math.max(1000, rawDt));
      }
    }
    return { values: out, gapBreaks };
  });

  const totalCompSpan = Math.max(
    1000,
    compressedTimes.values[compressedTimes.values.length - 1] - compressedTimes.values[0],
  );

  const firstPassSnapId = submissions?.find((s) => s.is_first_pass)?.matched_snapshot_id ?? null;
  const subBySnapId = new Map<string, ReplaySubmissionItem>();
  for (const s of submissions ?? []) {
    if (s.matched_snapshot_id) subBySnapId.set(s.matched_snapshot_id, s);
  }

  const points = snapshots.map((s, idx) => {
    const x =
      snapshots.length === 1
        ? width / 2
        : scaleMode === 'time'
          ? padX + (compressedTimes.values[idx] / totalCompSpan) * (width - padX * 2)
          : padX + (idx / (snapshots.length - 1)) * (width - padX * 2);
    const y = height - padY - (s.char_count / maxChars) * (height - padY * 2);
    return { x, y, snap: s, idx };
  });

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const verdictById = new Map((pasteVerdicts ?? []).map((v) => [v.id, v]));
  const snapIdxById = new Map(snapshots.map((s, idx) => [s.id, idx]));

  const minSnapTs = times[0];
  const maxSnapTs = times[times.length - 1];

  const pasteMarkers = pasteEvents
    .filter((t) => {
      if (t.event_type !== 'paste') return false;
      const ts = new Date(t.created_at).getTime();
      return ts >= minSnapTs - 120_000 && ts <= maxSnapTs + 120_000;
    })
    .map((t) => {
      const verdict = verdictById.get(t.id);
      const ts = new Date(t.created_at).getTime();
      let nearestIdx =
        verdict?.matched_snapshot_id != null
          ? (snapIdxById.get(verdict.matched_snapshot_id) ?? -1)
          : -1;
      if (nearestIdx < 0) {
        nearestIdx = 0;
        let bestDist = Math.abs(times[0] - ts);
        for (let i = 1; i < times.length; i += 1) {
          const dist = Math.abs(times[i] - ts);
          if (dist < bestDist) {
            bestDist = dist;
            nearestIdx = i;
          }
        }
      }
      const x = points[nearestIdx]?.x ?? width / 2;
      const isVerified = !verdict || verdict.effective_external_chars > 0;
      return {
        id: t.id,
        x,
        targetIdx: nearestIdx,
        chars: t.pasted_chars,
        effChars: verdict?.effective_external_chars ?? t.pasted_chars,
        isVerified,
        status: verdict?.status ?? 'verified_external',
        createdAt: t.created_at,
      };
    });

  return (
    <div className="border rounded p-2 mb-2 bg-body-tertiary">
      <div className="d-flex flex-wrap justify-content-between align-items-center small text-muted mb-1 gap-2">
        <span>نمودار «نبض کدنویسی» (کلیک برای پرش به فریم یا Paste)</span>
        <div className="d-flex flex-wrap align-items-center gap-2">
          <span>
            <span className="text-danger">●</span> جهش ≥ {LARGE_JUMP_CHARS}
          </span>
          <span>
            <span className="text-danger">▲</span> Paste خارجی
          </span>
          <span>
            <span className="text-secondary">▲</span> Paste داخلی/کد خود
          </span>
          <span>
            <span className="text-success">★</span> اولین قبولی ۱۰۰٪
          </span>
          <span>
            <span className="text-warning">●</span> ارسال ناقص
          </span>
          <div className="btn-group btn-group-sm">
            <button
              type="button"
              className={`btn py-0 px-2 ${scaleMode === 'step' ? 'btn-primary' : 'btn-outline-secondary'}`}
              style={{ fontSize: '0.72rem' }}
              onClick={() => onToggleScale('step')}
            >
              فریم‌به‌فریم
            </button>
            <button
              type="button"
              className={`btn py-0 px-2 ${scaleMode === 'time' ? 'btn-primary' : 'btn-outline-secondary'}`}
              style={{ fontSize: '0.72rem' }}
              onClick={() => onToggleScale('time')}
            >
              مقیاس زمانی
            </button>
          </div>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100"
        style={{ height: '100px', display: 'block' }}
        role="img"
        aria-label="نمودار رشد کد در طول زمان"
      >
        {scaleMode === 'time' &&
          compressedTimes.gapBreaks.map((gb) => {
            const x1 = points[gb.prevIdx].x;
            const x2 = points[gb.nextIdx].x;
            const xm = (x1 + x2) / 2;
            return (
              <g key={`gap-${gb.prevIdx}-${gb.nextIdx}`}>
                <line
                  x1={xm}
                  y1={6}
                  x2={xm}
                  y2={height - 12}
                  stroke="#6c757d"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                  opacity="0.6"
                />
                <text
                  x={xm}
                  y={12}
                  textAnchor="middle"
                  fill="#6c757d"
                  fontSize="8.5"
                >
                  {`// ${gb.gapLabel}`}
                </text>
              </g>
            );
          })}
        <polyline fill="none" stroke="#0d6efd" strokeWidth="2" points={polyline} />
        {pasteMarkers.map((pm) => (
          <polygon
            key={`pm-${pm.id}`}
            points={`${pm.x},${height - 3} ${pm.x - 4.5},${height - 11} ${pm.x + 4.5},${height - 11}`}
            fill={pm.isVerified ? '#dc3545' : '#6c757d'}
            style={{ cursor: 'pointer' }}
            onClick={() => onSelect(pm.targetIdx)}
          >
            <title>
              {pm.isVerified
                ? `Paste خارجی تاییدشده: ${pm.chars} کاراکتر`
                : `Paste جابه‌جایی/کد خود دانشجو (${pm.chars} کاراکتر، بدون کد جدید)`}{' '}
              ({new Date(pm.createdAt).toLocaleTimeString('fa-IR')})
            </title>
          </polygon>
        ))}
        {points.map((p) => {
          const isJump =
            p.idx > 0 &&
            p.snap.trigger_source !== 'initial' &&
            p.snap.char_delta >= LARGE_JUMP_CHARS;
          const sub = subBySnapId.get(p.snap.id);
          const isFirstPass = firstPassSnapId != null && p.snap.id === firstPassSnapId;
          const isSubmit = p.snap.is_submit || p.snap.trigger_source === 'submit';
          const isFailedSubmit = isSubmit && sub?.score != null && sub.score < 0.9999;
          const fill = isFirstPass
            ? '#198754'
            : isJump
              ? '#dc3545'
              : isFailedSubmit
                ? '#ffc107'
                : isSubmit
                  ? '#198754'
                  : '#0d6efd';
          const isActive = p.idx === activeIndex;
          return (
            <g
              key={p.snap.id}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelect(p.idx)}
            >
              <circle
                cx={p.x}
                cy={p.y}
                r={isActive ? 6 : isFirstPass ? 6 : isJump || isSubmit ? 4.5 : 3}
                fill={fill}
                stroke={isFirstPass ? '#ffd43b' : isActive ? '#212529' : '#ffffff'}
                strokeWidth={isFirstPass || isActive ? 2 : 1}
              >
                <title>
                  فریم {p.idx + 1}: {p.snap.char_count} کاراکتر (تغییر{' '}
                  {p.snap.char_delta >= 0 ? `+${p.snap.char_delta}` : p.snap.char_delta})
                  {sub?.score != null ? ` — نمره ارسال: ${Math.round(sub.score * 100)}٪` : ''}
                  {isFirstPass ? ' ★ اولین قبولی ۱۰۰٪' : ''} —{' '}
                  {new Date(p.snap.created_at).toLocaleTimeString('fa-IR')}
                </title>
              </circle>
              {isFirstPass && (
                <text
                  x={p.x}
                  y={Math.max(10, p.y - 8)}
                  textAnchor="middle"
                  fill="#198754"
                  fontSize="10"
                  fontWeight="bold"
                >
                  ★
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function RenameEvidenceCard({
  evidence,
  directionLabel,
}: {
  evidence: PairRenameEvidence | null | undefined;
  directionLabel?: string;
}) {
  if (!evidence || (evidence.renamed_var_count === 0 && evidence.shared_fossil_count === 0)) {
    return null;
  }
  const consistencyPct = Math.round(evidence.bijection_consistency * 100);
  return (
    <div className="border rounded p-2 mb-3 bg-body-tertiary">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <div className="fw-semibold small d-flex align-items-center gap-2">
          <i className="bi bi-arrow-left-right text-danger" aria-hidden="true" />
          <span>شواهد تغییر نام متغیرها و الگوهای مشترک (AST)</span>
          {directionLabel && <span className="text-muted fw-normal">({directionLabel})</span>}
        </div>
        <div className="d-flex flex-wrap gap-1">
          {evidence.renamed_var_count > 0 && (
            <Badge bg={consistencyPct >= 80 ? 'danger' : 'warning'} text={consistencyPct >= 80 ? undefined : 'dark'}>
              ثبات نگاشت یک‌به‌یک: {consistencyPct}٪ ({evidence.renamed_var_count} متغیر)
            </Badge>
          )}
          {evidence.shared_fossil_count > 0 && (
            <Badge bg="dark">{evidence.shared_fossil_count} فسیل ساختاری مشترک</Badge>
          )}
        </div>
      </div>
      {evidence.rename_map_sample.length > 0 && (
        <div className="d-flex flex-wrap align-items-center gap-1 mb-2 small" dir="ltr">
          {evidence.rename_map_sample.map(([fromVar, toVar]) => (
            <span
              key={`${fromVar}->${toVar}`}
              className="border rounded px-2 py-0 bg-body font-monospace"
            >
              {fromVar} <span className="text-muted">→</span>{' '}
              <strong className="text-danger">{toVar}</strong>
            </span>
          ))}
        </div>
      )}
      {evidence.preserved_rare_vars.length > 0 && (
        <div className="small text-muted mb-1">
          شناسه‌های غیرمعمول بدون تغییر:{' '}
          {evidence.preserved_rare_vars.map((v) => (
            <code key={v} className="me-1">
              {v}
            </code>
          ))}
        </div>
      )}
      {evidence.fossil_labels_fa.length > 0 && (
        <div className="d-flex flex-wrap gap-1">
          {evidence.fossil_labels_fa.map((lbl) => (
            <span key={lbl} className="sh-int-chip sh-int-chip-neutral">
              {lbl}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function parseStrategiesMap(raw: unknown): Record<string, StrategyCluster[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, StrategyCluster[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue;
    const clusters: StrategyCluster[] = [];
    for (const item of v) {
      if (
        item &&
        typeof item === 'object' &&
        'label' in item &&
        'count' in item &&
        'pct' in item &&
        typeof item.label === 'string' &&
        typeof item.count === 'number' &&
        typeof item.pct === 'number'
      ) {
        clusters.push({ label: item.label, count: item.count, pct: item.pct });
      }
    }
    if (clusters.length > 0) result[k] = clusters;
  }
  return result;
}

function SubmissionHourChart({ rows }: { rows: SubmissionHourTimelineRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="text-muted small py-3 text-center">
        هنوز ارسالی برای ترسیم نمودار ساعتی ثبت نشده است.
      </div>
    );
  }

  const width = 760;
  const height = 158;
  const padX = 24;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxVal = Math.max(1, ...rows.map((r) => r.total_submissions));
  const barStep = plotW / rows.length;
  const barW = Math.max(4, Math.min(24, barStep * 0.72));

  const dueIso = rows.find((r) => r.due_date)?.due_date ?? null;
  const dueX = run(() => {
    if (!dueIso) return null;
    const dueMs = new Date(dueIso).getTime();
    const minMs = new Date(rows[0].hour_bucket).getTime();
    const maxMs = new Date(rows[rows.length - 1].hour_bucket).getTime() + 3_600_000;
    if (!Number.isFinite(dueMs) || dueMs < minMs || dueMs > maxMs) return null;
    const frac = (dueMs - minMs) / Math.max(1, maxMs - minMs);
    return padX + frac * plotW;
  });

  return (
    <div>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 small text-muted mb-2">
        <span>توزیع ساعتی ارسال‌های کلاس (کل ارسال‌ها در برابر ارسال‌های موفق)</span>
        <span className="d-flex flex-wrap gap-3">
          <span>
            <span className="text-primary">■</span> کل ارسال‌ها
          </span>
          <span>
            <span className="text-success">■</span> ارسال موفق (نمره کامل)
          </span>
          {dueX != null && (
            <span>
              <span className="text-danger">┃</span> خط پایان مهلت (Deadline)
            </span>
          )}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100"
        style={{ height: '158px', display: 'block' }}
        role="img"
        aria-label="نمودار ساعتی ارسال‌های تکلیف"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="var(--bs-border-color, #dee2e6)"
          strokeWidth="1"
        />
        {rows.map((r, idx) => {
          const x = padX + idx * barStep + (barStep - barW) / 2;
          const totalH = (r.total_submissions / maxVal) * plotH;
          const passedH = (r.passed_submissions / maxVal) * plotH;
          const label = new Date(r.hour_bucket).toLocaleString('fa-IR', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
          });
          const showTick =
            rows.length <= 10 ||
            idx === 0 ||
            idx === rows.length - 1 ||
            idx % Math.ceil(rows.length / 8) === 0;
          return (
            <g key={r.hour_bucket}>
              <rect
                x={x}
                y={padTop + plotH - totalH}
                width={barW}
                height={totalH}
                rx={2}
                fill="#0d6efd"
                fillOpacity={0.35}
              >
                <title>
                  {label}: {r.total_submissions} ارسال ({r.passed_submissions} موفق)
                </title>
              </rect>
              <rect
                x={x}
                y={padTop + plotH - passedH}
                width={barW}
                height={passedH}
                rx={2}
                fill="#198754"
                fillOpacity={0.85}
              >
                <title>
                  {label}: {r.passed_submissions} ارسال موفق از {r.total_submissions}
                </title>
              </rect>
              {showTick && (
                <text
                  x={x + barW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9"
                  fill="var(--bs-secondary-color, #6c757d)"
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
        {dueX != null && (
          <g>
            <line
              x1={dueX}
              y1={padTop - 4}
              x2={dueX}
              y2={padTop + plotH}
              stroke="#dc3545"
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
            <text x={dueX} y={11} textAnchor="middle" fontSize="9" fill="#dc3545">
              ددلاین
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

const CLUSTER_COLORS = [
  '#0d6efd',
  '#dc3545',
  '#198754',
  '#fd7e14',
  '#6f42c1',
  '#20c997',
  '#d63384',
];

function canonicalPairKey(a: string, b: string): string {
  const numA = BigInt(a);
  const numB = BigInt(b);
  return numA <= numB ? `${a}:${b}` : `${b}:${a}`;
}

function getSignalAxes(sig: StudentSignalRow): AuthenticityAxis[] {
  const raw = sig.process_metrics_json.axes;
  if (Array.isArray(raw) && raw.length > 0) {
    return raw as AuthenticityAxis[];
  }
  // Backwards-compatible fallback for older v1 runs
  const incScore =
    sig.workspace_id == null
      ? null
      : Math.max(0, Math.min(100, sig.snapshot_count >= 3 ? 95 : sig.snapshot_count * 30 + 15));
  const dbgScore =
    sig.workspace_id == null
      ? null
      : Math.max(
          0,
          Math.min(
            100,
            (sig.terminal_runs >= 2 ? 95 : sig.terminal_runs === 1 ? 65 : 40) -
              sig.terminal_suspicious_cmds * 35,
          ),
        );
  const telScore =
    sig.workspace_id == null
      ? null
      : Math.max(
          0,
          Math.min(
            100,
            100 -
              Math.min(55, Math.round(sig.total_pasted_chars / 5)) -
              Math.min(45, Math.round(sig.unexplained_chars / 6)),
          ),
        );
  const indScore = Math.max(
    0,
    Math.min(
      100,
      100 -
        Math.round(
          Math.max(sig.max_similarity, sig.ai_canary_similarity, sig.cross_term_similarity) * 0.65,
        ) -
        Math.min(25, sig.ai_signals_json.length * 8) -
        (sig.foreign_watermark_uids.length > 0 ? 50 : 0),
    ),
  );
  const statusOf = (v: number | null): AuthenticityAxis['status'] =>
    v == null ? 'na' : v >= 70 ? 'good' : v >= 40 ? 'warn' : 'bad';
  return [
    {
      key: 'incremental',
      label: 'تدریجی بودن نگارش',
      score: incScore,
      status: statusOf(incScore),
      details: [],
    },
    {
      key: 'debug_cycle',
      label: 'آزمایش و دیباگ',
      score: dbgScore,
      status: statusOf(dbgScore),
      details: [],
    },
    {
      key: 'telemetry_align',
      label: 'تطابق تله‌متری',
      score: telScore,
      status: statusOf(telScore),
      details: [],
    },
    {
      key: 'independence',
      label: 'استقلال از کلاس و AI',
      score: indScore,
      status: statusOf(indScore),
      details: [],
    },
  ];
}

function getSignalFactors(sig: StudentSignalRow): ScoreFactor[] {
  const raw = sig.process_metrics_json.factors;
  return Array.isArray(raw) ? (raw as ScoreFactor[]) : [];
}

function getSignalNextAction(sig: StudentSignalRow): NextBestAction | null {
  const raw = sig.process_metrics_json.next_action;
  if (raw && typeof raw === 'object' && 'code' in raw && 'label' in raw) {
    return raw as NextBestAction;
  }
  return null;
}

function CollusionNetworkGraph({
  pairs,
  studentSignals,
  patientZeroByCluster,
  canaryFreeAiClusters,
  baseUrl,
  blindMode,
  formatName,
  onSelectPair,
  onOpenTimeline,
}: {
  pairs: SimilarityPairRow[];
  studentSignals: StudentSignalRow[];
  patientZeroByCluster: Record<string, PatientZeroInfo>;
  canaryFreeAiClusters: Record<string, boolean>;
  baseUrl: string;
  blindMode: boolean;
  formatName: (userId: string, name: string | null, uid: string) => string;
  onSelectPair: (pairId: string) => void;
  onOpenTimeline: (questionId: string, clusterId: number) => void;
}) {
  const [showAllClusters, setShowAllClusters] = useState(false);
  const [hideClearedEdges, setHideClearedEdges] = useState(true);

  const signalByKey = run(() => {
    const map = new Map<string, StudentSignalRow>();
    for (const s of studentSignals) map.set(`${s.question_id}:${s.user_id}`, s);
    return map;
  });

  const allClusters = run(() => {
    const map = new Map<
      string,
      { questionId: string; qid: string; clusterId: number; pairs: SimilarityPairRow[] }
    >();
    for (const p of pairs) {
      if (p.cluster_id == null || p.is_suppressed) continue;
      if (hideClearedEdges && p.review_status === 'cleared') continue;
      const key = `${p.question_id}:${p.cluster_id}`;
      const existing = map.get(key);
      if (existing) {
        existing.pairs.push(p);
      } else {
        map.set(key, {
          questionId: p.question_id,
          qid: p.qid,
          clusterId: p.cluster_id,
          pairs: [p],
        });
      }
    }
    return [...map.values()].sort((a, b) => {
      const aConfirmed = a.pairs.filter(
        (p) => p.review_status === 'confirmed' || p.review_status === 'suspicious',
      ).length;
      const bConfirmed = b.pairs.filter(
        (p) => p.review_status === 'confirmed' || p.review_status === 'suspicious',
      ).length;
      if (bConfirmed !== aConfirmed) return bConfirmed - aConfirmed;
      const aMax = Math.max(...a.pairs.map((p) => Math.max(p.ast_similarity, p.containment)));
      const bMax = Math.max(...b.pairs.map((p) => Math.max(p.ast_similarity, p.containment)));
      if (bMax !== aMax) return bMax - aMax;
      return b.pairs.length - a.pairs.length;
    });
  });

  if (allClusters.length === 0) return null;

  const visibleClusters = showAllClusters ? allClusters : allClusters.slice(0, 6);

  return (
    <div className="card mb-3">
      <div className="card-header d-flex flex-wrap justify-content-between align-items-center gap-2">
        <span className="fw-semibold">
          <i className="bi bi-share me-1" aria-hidden="true" />
          گراف جهت‌دار شبکه خوشه‌های تشابه (نمایش {visibleClusters.length} از {allClusters.length}{' '}
          خوشه)
        </span>
        <div className="d-flex flex-wrap align-items-center gap-2 small">
          <span className="text-muted">
            <span className="text-primary">◉</span> منبع احتمالی |{' '}
            <span style={{ color: '#6f42c1' }}>➔</span> واترمارک |{' '}
            <span className="text-danger">➔</span> ≥ ۹۰٪ | <span className="text-warning">➔</span>{' '}
            ۷۵–۸۹٪
          </span>
          <Form.Check
            type="switch"
            id="graph-hide-cleared"
            label="مخفی‌کردن تبرئه‌شده‌ها"
            className="mb-0"
            checked={hideClearedEdges}
            onChange={(e) => setHideClearedEdges(e.target.checked)}
          />
          {allClusters.length > 6 && (
            <Button
              size="sm"
              variant="outline-primary"
              className="py-0 px-2"
              onClick={() => setShowAllClusters((v) => !v)}
            >
              {showAllClusters ? 'نمایش ۶ خوشه اول' : `نمایش همه (${allClusters.length})`}
            </Button>
          )}
        </div>
      </div>
      <div className="card-body">
        <div className="row g-3">
          {visibleClusters.map((cl) => {
            const cKey = `${cl.questionId}:${cl.clusterId}`;
            const pz = Object.hasOwn(patientZeroByCluster, cKey)
              ? patientZeroByCluster[cKey]
              : undefined;
            const isLikelySharedAi = Boolean(
              Object.hasOwn(canaryFreeAiClusters, cKey) && canaryFreeAiClusters[cKey],
            );
            const nodeMap = new Map<string, { userId: string; uid: string; label: string }>();
            for (const p of cl.pairs) {
              if (!nodeMap.has(p.user_id_a)) {
                nodeMap.set(p.user_id_a, {
                  userId: p.user_id_a,
                  uid: p.uid_a,
                  label: formatName(p.user_id_a, p.name_a, p.uid_a),
                });
              }
              if (!nodeMap.has(p.user_id_b)) {
                nodeMap.set(p.user_id_b, {
                  userId: p.user_id_b,
                  uid: p.uid_b,
                  label: formatName(p.user_id_b, p.name_b, p.uid_b),
                });
              }
            }
            const nodes = [...nodeMap.values()];
            const vbW = nodes.length > 7 ? 420 : 340;
            const vbH = nodes.length > 7 ? 240 : 200;
            const cx = vbW / 2;
            const cy = vbH / 2;
            const radius = nodes.length <= 2 ? 75 : Math.min(vbH / 2 - 34, 52 + nodes.length * 6);
            const posByUser = new Map<string, { x: number; y: number; angle: number }>();
            nodes.forEach((n, i) => {
              const angle = (2 * Math.PI * i) / nodes.length - Math.PI / 2;
              posByUser.set(n.userId, {
                x: cx + radius * Math.cos(angle),
                y: cy + radius * Math.sin(angle),
                angle,
              });
            });
            const markerId = `arrow-${cl.questionId}-${cl.clusterId}`;
            const wmMarkerId = `arrow-wm-${cl.questionId}-${cl.clusterId}`;

            return (
              <div key={cKey} className="col-md-6 col-xl-4">
                <div className="border rounded p-2 h-100 bg-body-tertiary">
                  <div className="d-flex justify-content-between align-items-center mb-1 gap-1 flex-wrap">
                    <span className="small fw-semibold d-flex align-items-center flex-wrap gap-1">
                      <Badge bg="dark">خوشه {cl.clusterId}</Badge>
                      <code>{cl.qid}</code> ({nodes.length} نفر)
                      {isLikelySharedAi && (
                        <Badge
                          bg="info"
                          text="dark"
                          title="زمان ارسال پراکنده، بدون باگ مشترک، PEP8 بسیار بالا و سیگنال AI — احتمال منبع مشترک LLM"
                        >
                          احتمال منبع مشترک AI
                        </Badge>
                      )}
                    </span>
                    <div className="d-flex gap-1">
                      <Button
                        size="sm"
                        variant="outline-primary"
                        className="py-0 px-2"
                        style={{ fontSize: '0.72rem' }}
                        onClick={() => onOpenTimeline(cl.questionId, cl.clusterId)}
                      >
                        <i className="bi bi-graph-up me-1" aria-hidden="true" />
                        تایم‌لاین
                      </Button>
                      <a
                        href={`${baseUrl}/cluster/${cl.questionId}/${cl.clusterId}/report${blindMode ? '?blind=1' : ''}`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-sm btn-outline-secondary py-0 px-2"
                        style={{ fontSize: '0.72rem' }}
                      >
                        <i className="bi bi-printer" aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                  <svg
                    viewBox={`0 0 ${vbW} ${vbH}`}
                    className="w-100"
                    style={{ height: nodes.length > 7 ? '220px' : '190px', display: 'block' }}
                    role="img"
                    aria-label={`گراف خوشه ${cl.clusterId}`}
                  >
                    <defs>
                      <marker
                        id={markerId}
                        viewBox="0 0 10 10"
                        refX="18"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--bs-secondary-color, #6c757d)" />
                      </marker>
                      <marker
                        id={wmMarkerId}
                        viewBox="0 0 10 10"
                        refX="18"
                        refY="5"
                        markerWidth="7"
                        markerHeight="7"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#6f42c1" />
                      </marker>
                    </defs>
                    {cl.pairs.map((p) => {
                      const pA = posByUser.get(p.user_id_a);
                      const pB = posByUser.get(p.user_id_b);
                      if (!pA || !pB) return null;

                      const sigA = signalByKey.get(`${cl.questionId}:${p.user_id_a}`);
                      const sigB = signalByKey.get(`${cl.questionId}:${p.user_id_b}`);
                      const aCopiedFromB = sigA?.foreign_watermark_uids.includes(p.uid_b) ?? false;
                      const bCopiedFromA = sigB?.foreign_watermark_uids.includes(p.uid_a) ?? false;

                      let from = pA;
                      let to = pB;
                      let directed = false;
                      let isWatermarkEdge = false;

                      if (bCopiedFromA && !aCopiedFromB) {
                        from = pA;
                        to = pB;
                        directed = true;
                        isWatermarkEdge = true;
                      } else if (aCopiedFromB && !bCopiedFromA) {
                        from = pB;
                        to = pA;
                        directed = true;
                        isWatermarkEdge = true;
                      } else {
                        const tA = Date.parse(p.submitted_at_a);
                        const tB = Date.parse(p.submitted_at_b);
                        if (
                          Number.isFinite(tA) &&
                          Number.isFinite(tB) &&
                          Math.abs(tA - tB) >= 60_000
                        ) {
                          directed = true;
                          if (tB < tA) {
                            from = pB;
                            to = pA;
                          }
                        }
                      }

                      const effSim = Math.max(p.ast_similarity, p.containment);
                      const stroke = isWatermarkEdge
                        ? '#6f42c1'
                        : p.review_status === 'cleared'
                          ? '#adb5bd'
                          : effSim >= 90
                            ? '#dc3545'
                            : '#f59e0b';
                      const sw = isWatermarkEdge ? 3.5 : effSim >= 90 ? 3 : 2;
                      return (
                        <g
                          key={p.id}
                          style={{ cursor: 'pointer' }}
                          onClick={() => onSelectPair(p.id)}
                        >
                          <line
                            x1={from.x}
                            y1={from.y}
                            x2={to.x}
                            y2={to.y}
                            stroke={stroke}
                            strokeWidth={sw}
                            strokeDasharray={p.review_status === 'cleared' ? '4 3' : undefined}
                            markerEnd={
                              directed
                                ? `url(#${isWatermarkEdge ? wmMarkerId : markerId})`
                                : undefined
                            }
                          >
                            <title>
                              AST: {p.ast_similarity}٪ | Containment: {p.containment}٪
                              {isWatermarkEdge ? ' | جهت ثابت‌شده با واترمارک' : ''} | کلیک برای
                              مقایسه
                            </title>
                          </line>
                          <text
                            x={(from.x + to.x) / 2}
                            y={(from.y + to.y) / 2 - 4}
                            textAnchor="middle"
                            fontSize="9"
                            fill="var(--bs-secondary-color, #495057)"
                          >
                            {effSim}٪
                          </text>
                        </g>
                      );
                    })}
                    {nodes.map((n) => {
                      const pt = posByUser.get(n.userId)!;
                      const isPz = pz?.user_id === n.userId;
                      const shortLabel = n.label.length > 14 ? `${n.label.slice(0, 13)}…` : n.label;
                      const labelOffsetY = Math.sin(pt.angle) < -0.3 ? -16 : 22;
                      return (
                        <g key={n.userId}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={isPz ? 13 : 10}
                            fill={isPz ? '#0d6efd' : 'var(--bs-emphasis-color, #343a40)'}
                            stroke={isPz ? '#9ec5fe' : 'var(--bs-body-bg, #ffffff)'}
                            strokeWidth={isPz ? 3 : 1.5}
                          >
                            <title>
                              {n.label}
                              {isPz
                                ? ` (منبع احتمالی — اطمینان ${pz.confidence === 'high' ? 'بالا' : pz.confidence === 'medium' ? 'متوسط' : 'پایین'}: ${pz.reason})`
                                : ''}
                            </title>
                          </circle>
                          <text
                            x={pt.x}
                            y={pt.y + labelOffsetY}
                            textAnchor="middle"
                            fontSize="10"
                            fill="var(--bs-body-color, #212529)"
                          >
                            {shortLabel}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function ClusterTimelineSvg({
  data,
  formatName,
}: {
  data: ClusterTimelineResponse;
  formatName: (userId: string, name: string | null, uid: string) => string;
}) {
  const allFileNames = run(() => {
    const counts = new Map<string, number>();
    for (const m of data.members) {
      for (const s of m.snapshots) {
        counts.set(s.file_name, (counts.get(s.file_name) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => {
        if (a[0].endsWith('vscode_solution.py')) return -1;
        if (b[0].endsWith('vscode_solution.py')) return 1;
        return b[1] - a[1];
      })
      .map(([name]) => name);
  });

  const [selectedFile, setSelectedFile] = useState<string>(allFileNames[0] ?? '');
  const [zoomMode, setZoomMode] = useState<'all' | 'active_window' | 'tight'>('all');

  const activeFile =
    selectedFile && allFileNames.includes(selectedFile) ? selectedFile : (allFileNames[0] ?? '');

  // Filter each member's snapshots to the selected file and their latest workspace_version
  const filteredMembers = data.members.map((m) => {
    const fileSnaps = activeFile
      ? m.snapshots.filter((s) => s.file_name === activeFile)
      : m.snapshots;
    const maxVer =
      fileSnaps.length > 0 ? Math.max(...fileSnaps.map((s) => s.workspace_version)) : 1;
    const verSnaps = fileSnaps.filter((s) => s.workspace_version === maxVer);
    return { ...m, filteredSnapshots: verSnaps };
  });

  const allTimes: number[] = [];
  const subTimes: number[] = [];
  let maxChars = 100;
  for (const m of filteredMembers) {
    const st = new Date(m.submitted_at).getTime();
    allTimes.push(st);
    subTimes.push(st);
    for (const s of m.filteredSnapshots) {
      allTimes.push(new Date(s.created_at).getTime());
      if (s.char_count > maxChars) maxChars = s.char_count;
    }
    for (const pe of m.paste_events) {
      allTimes.push(new Date(pe.created_at).getTime());
    }
  }

  const rawMinT = Math.min(...allTimes);
  const rawMaxT = Math.max(...allTimes);
  const minSubT = Math.min(...subTimes);
  const maxSubT = Math.max(...subTimes);

  let minT = rawMinT;
  let maxT = rawMaxT;
  if (zoomMode === 'active_window') {
    minT = Math.max(rawMinT, minSubT - 2 * 3600_000);
    maxT = Math.min(rawMaxT, maxSubT + 15 * 60_000);
  } else if (zoomMode === 'tight') {
    minT = Math.max(rawMinT, minSubT - 30 * 60_000);
    maxT = Math.min(rawMaxT, maxSubT + 10 * 60_000);
  }
  const spanT = Math.max(60_000, maxT - minT);

  const width = 760;
  const height = 230;
  const padX = 36;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const toX = (ts: number) => padX + Math.max(0, Math.min(1, (ts - minT) / spanT)) * plotW;
  const toY = (chars: number) => padTop + plotH - (chars / maxChars) * plotH;

  return (
    <div>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <div className="d-flex flex-wrap gap-3 small">
          {filteredMembers.map((m, i) => (
            <span key={m.user_id} className="d-inline-flex align-items-center gap-1">
              <span
                style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '50%',
                  display: 'inline-block',
                  backgroundColor: CLUSTER_COLORS[i % CLUSTER_COLORS.length],
                }}
              />
              <strong>{formatName(m.user_id, m.name, m.uid)}</strong>
              <span className="text-muted">
                (ارسال: {new Date(m.submitted_at).toLocaleTimeString('fa-IR')})
              </span>
            </span>
          ))}
        </div>
        <div className="d-flex flex-wrap align-items-center gap-2">
          {allFileNames.length > 1 && (
            <Form.Select
              size="sm"
              aria-label="فایل تایم‌لاین"
              style={{ width: 'auto' }}
              value={activeFile}
              onChange={(e) => setSelectedFile(e.target.value)}
            >
              {allFileNames.map((fn) => (
                <option key={fn} value={fn}>
                  {fn}
                </option>
              ))}
            </Form.Select>
          )}
          <div className="btn-group btn-group-sm" role="group" aria-label="زوم زمانی">
            <Button
              variant={zoomMode === 'all' ? 'primary' : 'outline-secondary'}
              onClick={() => setZoomMode('all')}
            >
              کل بازه
            </Button>
            <Button
              variant={zoomMode === 'active_window' ? 'primary' : 'outline-secondary'}
              onClick={() => setZoomMode('active_window')}
            >
              بازه ارسال‌ها
            </Button>
            <Button
              variant={zoomMode === 'tight' ? 'primary' : 'outline-secondary'}
              onClick={() => setZoomMode('tight')}
            >
              ±۳۰ دقیقه
            </Button>
          </div>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100 border rounded bg-body-tertiary"
        style={{ height: '230px', display: 'block' }}
        role="img"
        aria-label="تایم‌لاین مشترک اعضای خوشه"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="var(--bs-border-color, #dee2e6)"
        />
        {filteredMembers.map((m, i) => {
          const color = CLUSTER_COLORS[i % CLUSTER_COLORS.length];
          const inWindowSnaps = m.filteredSnapshots.filter((s) => {
            const t = new Date(s.created_at).getTime();
            return t >= minT && t <= maxT;
          });
          const pts = inWindowSnaps.map((s) => ({
            x: toX(new Date(s.created_at).getTime()),
            y: toY(s.char_count),
            s,
          }));
          const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          const subTs = new Date(m.submitted_at).getTime();
          const subX = toX(subTs);
          const inWindowPastes = m.paste_events.filter((pe) => {
            const t = new Date(pe.created_at).getTime();
            return t >= minT && t <= maxT;
          });
          return (
            <g key={m.user_id}>
              {pts.length >= 2 && (
                <polyline fill="none" stroke={color} strokeWidth="2.2" points={poly} />
              )}
              {pts.map((p) => (
                <circle
                  key={p.s.id}
                  cx={p.x}
                  cy={p.y}
                  r={p.s.char_delta >= 80 ? 5 : 3}
                  fill={p.s.char_delta >= 80 ? '#dc3545' : color}
                  stroke="var(--bs-body-bg, #ffffff)"
                  strokeWidth="1"
                >
                  <title>
                    {formatName(m.user_id, m.name, m.uid)} — {p.s.char_count} کاراکتر (تغییر{' '}
                    {p.s.char_delta >= 0 ? `+${p.s.char_delta}` : p.s.char_delta}) در{' '}
                    {new Date(p.s.created_at).toLocaleString('fa-IR')}
                  </title>
                </circle>
              ))}
              {inWindowPastes.map((pe) => {
                const px = toX(new Date(pe.created_at).getTime());
                const py = padTop + plotH - 8 - (i % 4) * 10;
                return (
                  <polygon
                    key={pe.id}
                    points={`${px},${py - 5} ${px + 5},${py} ${px},${py + 5} ${px - 5},${py}`}
                    fill="#dc3545"
                    stroke={color}
                    strokeWidth="1.2"
                  >
                    <title>
                      Paste ({pe.source_area}): {pe.pasted_chars} کاراکتر —{' '}
                      {formatName(m.user_id, m.name, m.uid)} در{' '}
                      {new Date(pe.created_at).toLocaleString('fa-IR')}
                    </title>
                  </polygon>
                );
              })}
              {subTs >= minT && subTs <= maxT && (
                <line
                  x1={subX}
                  y1={padTop}
                  x2={subX}
                  y2={padTop + plotH}
                  stroke={color}
                  strokeDasharray="3 3"
                  strokeOpacity={0.55}
                >
                  <title>
                    زمان ارسال {formatName(m.user_id, m.name, m.uid)}:{' '}
                    {new Date(m.submitted_at).toLocaleString('fa-IR')}
                  </title>
                </line>
              )}
            </g>
          );
        })}
        <text x={padX} y={height - 10} fontSize="10" fill="var(--bs-secondary-color, #6c757d)">
          {new Date(minT).toLocaleString('fa-IR', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </text>
        <text
          x={width - padX}
          y={height - 10}
          textAnchor="end"
          fontSize="10"
          fill="var(--bs-secondary-color, #6c757d)"
        >
          {new Date(maxT).toLocaleString('fa-IR', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </text>
      </svg>
    </div>
  );
}

export function InstructorAssessmentIntegrity({
  assessmentTitle,
  baseUrl,
  csrfToken,
  canEdit,
  isBaseline: initialIsBaseline,
  scoringPreset: initialScoringPreset = 'standard_homework',
  autoAnalysisEnabled: initialAutoAnalysisEnabled = true,
  requireVerifiedCraftForCrowns: initialRequireVerifiedCraftForCrowns = true,
  pendingNewSubmissionsCount = 0,
  allowedConstructs: initialAllowedConstructs = [],
  disallowedConstructs: initialDisallowedConstructs = [],
  questionConstructOverrides: initialQuestionConstructOverrides = {},
  baselineStatus = { baseline_assessments: 0, analyzed_baseline_assessments: 0 },
  latestRun,
  activeRun: initialActiveRun = null,
  studentSignals: initialSignals,
  similarityPairs: initialPairs,
  patientZeroByCluster,
  canaryFreeAiClusters = {},
  questionOptions = [],
  questionReferences: initialQuestionReferences = [],
  errorHeatmap,
  testCaseBreakdown,
  strugglingStudents,
  repeatPairs,
  hourTimeline,
  whitelistedPairs: initialWhitelistedPairs,
  auditLogs = [],
  awardedKudos: initialAwardedKudos = [],
}: {
  assessmentId: string;
  assessmentTitle: string;
  baseUrl: string;
  csrfToken: string;
  canEdit: boolean;
  isBaseline: boolean;
  scoringPreset?: ScoringPreset;
  autoAnalysisEnabled?: boolean;
  requireVerifiedCraftForCrowns?: boolean;
  pendingNewSubmissionsCount?: number;
  allowedConstructs?: string[];
  disallowedConstructs?: string[];
  questionConstructOverrides?: QuestionConstructOverridesMap;
  baselineStatus?: { baseline_assessments: number; analyzed_baseline_assessments: number };
  latestRun: LatestRunInfo | null;
  activeRun?: ActiveRunInfo | null;
  studentSignals: StudentSignalRow[];
  similarityPairs: SimilarityPairRow[];
  patientZeroByCluster: Record<string, PatientZeroInfo>;
  canaryFreeAiClusters?: Record<string, boolean>;
  questionOptions?: AssessmentQuestionOption[];
  questionReferences?: QuestionReferenceRow[];
  errorHeatmap: ErrorHeatmapRow[];
  testCaseBreakdown: TestCaseBreakdownRow[];
  strugglingStudents: StrugglingStudentRow[];
  repeatPairs: RepeatPairRow[];
  hourTimeline: SubmissionHourTimelineRow[];
  whitelistedPairs: WhitelistedPairRow[];
  auditLogs?: IntegrityAuditLogRow[];
  awardedKudos?: AssessmentCleanCodeKudosRow[];
}) {
  const [signals, setSignals] = useState<StudentSignalRow[]>(initialSignals);
  const [pairs, setPairs] = useState<SimilarityPairRow[]>(initialPairs);
  const [whitelistedPairs, setWhitelistedPairs] =
    useState<WhitelistedPairRow[]>(initialWhitelistedPairs);
  const whitelistedKeys = new Set(
    whitelistedPairs.map((w) => canonicalPairKey(w.user_id_a, w.user_id_b)),
  );
  const [whitelistSaving, setWhitelistSaving] = useState(false);
  const [whitelistReason, setWhitelistReason] = useState('');
  const [whitelistScope, setWhitelistScope] = useState<'assessment' | 'course_instance'>(
    'assessment',
  );
  const [actionToast, setActionToast] = useState<{
    variant: 'success' | 'danger';
    text: string;
  } | null>(null);
  const [blindMode, setBlindMode] = useState(false);
  const [isBaseline, setIsBaseline] = useState(initialIsBaseline);
  const [scoringPreset, setScoringPreset] = useState<ScoringPreset>(initialScoringPreset);
  const [autoAnalysisEnabled, setAutoAnalysisEnabled] = useState(initialAutoAnalysisEnabled);
  const [requireVerifiedCraftForCrowns, setRequireVerifiedCraftForCrowns] = useState(
    initialRequireVerifiedCraftForCrowns,
  );
  const [allowedConstructs, setAllowedConstructs] = useState<string[]>(initialAllowedConstructs);
  const [disallowedConstructs, setDisallowedConstructs] = useState<string[]>(
    initialDisallowedConstructs,
  );
  const [questionConstructOverrides, setQuestionConstructOverrides] =
    useState<QuestionConstructOverridesMap>(initialQuestionConstructOverrides);
  const [overrideQuestionId, setOverrideQuestionId] = useState<string>(
    questionOptions[0]?.question_id ?? '',
  );
  const [savingBaseline, setSavingBaseline] = useState(false);
  const [questionFilter, setQuestionFilter] = useState<string>('all');
  const [minRiskFilter, setMinRiskFilter] = useState<number>(0);
  const [passedOnlyFilter, setPassedOnlyFilter] = useState<boolean>(false);
  const [kudosOnlyFilter, setKudosOnlyFilter] = useState<boolean>(false);
  const [signalReviewFilter, setSignalReviewFilter] = useState<string>('all');
  const [signalSearchQuery, setSignalSearchQuery] = useState<string>('');
  const [signalSortBy, setSignalSortBy] = useState<'risk_desc' | 'risk_asc' | 'paste_desc'>(
    'risk_desc',
  );
  const [signalViewMode, setSignalViewMode] = useState<'by_question' | 'by_student'>('by_question');
  const [quickPreset, setQuickPreset] = useState<
    'all' | 'urgent' | 'copiers' | 'sources' | 'paste' | 'peers' | 'syllabus' | 'kudos' | 'reviewed'
  >('all');
  const [showTaGuide, setShowTaGuide] = useState<boolean>(true);
  const toggleTaGuide = () => {
    setShowTaGuide((prev) => !prev);
  };
  const [reviewFilter, setReviewFilter] = useState<string>('all');
  const [pairSearchQuery, setPairSearchQuery] = useState<string>('');
  const [pairSortBy, setPairSortBy] = useState<'ast_desc' | 'containment_desc' | 'gap_asc'>(
    'ast_desc',
  );
  const [drawerUserId, setDrawerUserId] = useState<string | null>(null);
  const [thresholdPct, setThresholdPct] = useState<number>(latestRun?.threshold_pct ?? 75);
  const [maxDfPct, setMaxDfPct] = useState<number>(() => {
    const ratio = Number(latestRun?.summary_json.max_df_ratio ?? 0.45);
    return Number.isFinite(ratio) ? Math.round(ratio * 100) : 45;
  });

  // Async background analysis state
  const [liveRun, setLiveRun] = useState<ActiveRunInfo | null>(initialActiveRun);
  const [startingRun, setStartingRun] = useState(false);

  // Settings & Reference/Canary Manager modal state
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [questionReferences, setQuestionReferences] =
    useState<QuestionReferenceRow[]>(initialQuestionReferences);
  const [newRefQuestionId, setNewRefQuestionId] = useState<string>(
    questionOptions[0]?.question_id ?? '',
  );
  const [newRefKind, setNewRefKind] = useState<'solution' | 'ai_canary'>('ai_canary');
  const [newRefLabel, setNewRefLabel] = useState('');
  const [newRefCode, setNewRefCode] = useState('');
  const [savingRef, setSavingRef] = useState(false);

  // Student Signal Verify modal state
  const [reviewingSignal, setReviewingSignal] = useState<StudentSignalRow | null>(null);
  const [sigReviewStatus, setSigReviewStatus] = useState<SignalReviewStatus>('unreviewed');
  const [sigReviewNotes, setSigReviewNotes] = useState('');
  const [savingSignalReview, setSavingSignalReview] = useState(false);

  // Pair Diff multi-file selector & Sync Scroll
  const [diffFileIdxA, setDiffFileIdxA] = useState(0);
  const [diffFileIdxB, setDiffFileIdxB] = useState(0);
  const [syncScroll, setSyncScroll] = useState(true);
  const diffScrollARef = useRef<HTMLPreElement | null>(null);
  const diffScrollBRef = useRef<HTMLPreElement | null>(null);
  const scrollingPaneRef = useRef<'a' | 'b' | null>(null);

  // Reference Diff multi-file student selector
  const [refStudentFileIdx, setRefStudentFileIdx] = useState(0);

  // Poll running background analysis every 2s until completed or failed.
  useEffect(() => {
    if (liveRun?.status !== 'running') return;
    const timer = window.setInterval(() => {
      void fetch(`${baseUrl}/run/${liveRun.id}/status.json`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { status?: string; summary_json?: Record<string, unknown> } | null) => {
          if (!data?.status) return;
          if (data.status === 'completed') {
            window.location.reload();
          } else if (data.status === 'failed') {
            setLiveRun((prev) =>
              prev
                ? {
                    ...prev,
                    status: 'failed',
                    summary_json: data.summary_json ?? prev.summary_json,
                  }
                : null,
            );
          }
        })
        .catch(() => {
          // Retry on next interval
        });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [liveRun, baseUrl]);

  const studentSignals = signals;

  // Deterministic anonymization map shared across exports, reports, and modals
  const blindMap = run(() => {
    if (!blindMode) return null;
    return buildDeterministicBlindMap([
      ...studentSignals.map((s) => s.user_id),
      ...pairs.flatMap((p) => [p.user_id_a, p.user_id_b]),
      ...strugglingStudents.map((s) => s.user_id),
      ...repeatPairs.flatMap((rp) => [rp.user_id_a, rp.user_id_b]),
      ...whitelistedPairs.flatMap((wp) => [wp.user_id_a, wp.user_id_b]),
      ...initialAwardedKudos.map((k) => k.student_user_id),
      ...auditLogs.flatMap((l) => (l.user_id_b ? [l.user_id_a, l.user_id_b] : [l.user_id_a])),
    ]);
  });

  const formatStudentName = (userId: string, name: string | null, uid: string): string => {
    if (!blindMode) return name ?? uid;
    return blindMap?.get(userId) ?? 'دانشجوی ناشناس';
  };

  const formatStudentUid = (userId: string, uid: string): string => {
    if (!blindMode) return uid;
    return blindMap?.get(userId) ?? 'ناشناس';
  };

  // Side-by-side Diff modal state
  const [diffData, setDiffData] = useState<PairDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [reviewStatus, setReviewStatus] =
    useState<SimilarityPairRow['review_status']>('unreviewed');
  const [reviewerNotes, setReviewerNotes] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  // Code Replay modal state
  const [replayTitle, setReplayTitle] = useState('');
  const [replayUser, setReplayUser] = useState<{
    userId: string;
    userName: string | null;
    uid: string;
    qid: string;
  } | null>(null);
  const [replaySignal, setReplaySignal] = useState<StudentSignalRow | null>(null);
  const [replayData, setReplayData] = useState<ReplayResponse | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replayFile, setReplayFile] = useState<string>('');
  const [replayIndex, setReplayIndex] = useState(0);
  const [replaySpeedMs, setReplaySpeedMs] = useState(900);
  const [replayScaleMode, setReplayScaleMode] = useState<'step' | 'time'>('time');
  const [replaySessionIdx, setReplaySessionIdx] = useState<number | null>(null);
  const [replaySmartSkip, setReplaySmartSkip] = useState(false);
  const [replayVerdictSaving, setReplayVerdictSaving] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);

  const replayFiles = run(() => {
    if (!replayData) return [] as string[];
    const seen = new Set<string>();
    for (const s of replayData.snapshots) seen.add(s.file_name);
    return [...seen];
  });

  const activeReplayFile =
    replayFile && replayFiles.includes(replayFile) ? replayFile : (replayFiles[0] ?? '');

  const replayFileSnapshots = run(() => {
    if (!replayData) return [] as ReplayResponse['snapshots'];
    const byFile = !activeReplayFile
      ? replayData.snapshots
      : replayData.snapshots.filter((s) => s.file_name === activeReplayFile);
    if (replaySessionIdx == null || !replayData.sessions) return byFile;
    const targetSess = replayData.sessions.find((s) => s.session_index === replaySessionIdx);
    if (!targetSess) return byFile;
    const sStart = new Date(targetSess.start_at).getTime() - 1000;
    const sEnd = new Date(targetSess.end_at).getTime() + 1000;
    const scoped = byFile.filter((snap) => {
      const ts = new Date(snap.created_at).getTime();
      return ts >= sStart && ts <= sEnd;
    });
    return scoped.length > 0 ? scoped : byFile;
  });

  const replayVerifiedPasteSnapIds = run(() => {
    const set = new Set<string>();
    for (const pv of replayData?.paste_verdicts ?? []) {
      if (pv.effective_external_chars > 0 && pv.matched_snapshot_id) {
        set.add(pv.matched_snapshot_id);
      }
    }
    return set;
  });

  // Reference / AI Canary Diff modal state
  const [refDiffData, setRefDiffData] = useState<ReferenceDiffResponse | null>(null);
  const [refDiffLoading, setRefDiffLoading] = useState(false);
  const [refDiffError, setRefDiffError] = useState<string | null>(null);
  const [selectedRefIdx, setSelectedRefIdx] = useState(0);

  // Multi-Student Cluster Timeline modal state
  const [clusterTimeline, setClusterTimeline] = useState<ClusterTimelineResponse | null>(null);
  const [clusterTimelineLoading, setClusterTimelineLoading] = useState(false);
  const [clusterTimelineError, setClusterTimelineError] = useState<string | null>(null);

  // Oral Defense modal state
  const [oralData, setOralData] = useState<OralDefenseResponse | null>(null);
  const [oralLoading, setOralLoading] = useState(false);
  const [oralError, setOralError] = useState<string | null>(null);
  const [oralUserId, setOralUserId] = useState<string | null>(null);
  const [oralCopied, setOralCopied] = useState(false);
  const [expandedExpectedAnswers, setExpandedExpectedAnswers] = useState<Record<number, boolean>>(
    {},
  );
  const [oralVerdictSaving, setOralVerdictSaving] = useState(false);

  // Clean Code Kudos state (persisted from server)
  const [awardedKudosList, setAwardedKudosList] =
    useState<AssessmentCleanCodeKudosRow[]>(initialAwardedKudos);
  const awardedKudosMap = new Map(awardedKudosList.map((k) => [k.submission_id, k]));
  const [awardingKudosId, setAwardingKudosId] = useState<string | null>(null);
  const [kudosModalTarget, setKudosModalTarget] = useState<{
    submissionId: string;
    studentName: string;
    qid: string;
    isEdit: boolean;
  } | null>(null);
  const [kudosModalType, setKudosModalType] = useState<'clean_code' | 'creative_solution'>(
    'clean_code',
  );
  const [kudosModalNote, setKudosModalNote] = useState('');
  const [kudosModalError, setKudosModalError] = useState<string | null>(null);

  const openKudosModal = (
    params: { submissionId: string; studentName: string; qid: string },
    existingKudos?: AssessmentCleanCodeKudosRow,
  ) => {
    setKudosModalTarget({
      ...params,
      isEdit: Boolean(existingKudos),
    });
    setKudosModalType(existingKudos?.kudos_type ?? 'clean_code');
    setKudosModalNote(existingKudos?.note ?? '');
    setKudosModalError(null);
  };

  // Watermark Decoder state
  const [watermarkText, setWatermarkText] = useState('');
  const [watermarkUsers, setWatermarkUsers] = useState<WatermarkUser[] | null>(null);
  const [watermarkLoading, setWatermarkLoading] = useState(false);
  const [watermarkError, setWatermarkError] = useState<string | null>(null);

  // Advance code replay frame automatically while playing (supports Smart-Skip for major edits).
  useEffect(() => {
    if (!isPlaying || replayFileSnapshots.length <= 1) return;
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev + 1 >= replayFileSnapshots.length) {
          setIsPlaying(false);
          return prev;
        }
        if (!replaySmartSkip) {
          return prev + 1;
        }
        for (let k = prev + 1; k < replayFileSnapshots.length; k += 1) {
          const s = replayFileSnapshots[k];
          const isImportant =
            k === replayFileSnapshots.length - 1 ||
            s.is_submit ||
            s.trigger_source === 'submit' ||
            Math.abs(s.char_delta) >= 18 ||
            replayVerifiedPasteSnapIds.has(s.id);
          if (isImportant) {
            return k;
          }
        }
        return replayFileSnapshots.length - 1;
      });
    }, replaySpeedMs);
    return () => window.clearInterval(timer);
  }, [
    isPlaying,
    replayFileSnapshots,
    replaySpeedMs,
    replaySmartSkip,
    replayVerifiedPasteSnapIds,
  ]);

  // Keyboard shortcuts (ArrowLeft, ArrowRight, Space, J=next jump/paste, S=next submit) in Replay Studio.
  useEffect(() => {
    if (!replayData || replayFileSnapshots.length === 0) return;
    const handleKey = (e: KeyboardEvent) => {
      const tag = (e.target instanceof Element ? e.target.tagName : '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setReplayIndex((prev) => Math.min(replayFileSnapshots.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setReplayIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        setIsPlaying(false);
        setReplayIndex((prev) => {
          const jumps = replayFileSnapshots
            .map((s, i) =>
              (i > 0 && s.trigger_source !== 'initial' && s.char_delta >= LARGE_JUMP_CHARS) ||
              replayVerifiedPasteSnapIds.has(s.id)
                ? i
                : -1,
            )
            .filter((i) => i >= 0);
          if (jumps.length === 0) return prev;
          return jumps.find((j) => j > prev) ?? jumps[0];
        });
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        setIsPlaying(false);
        setReplayIndex((prev) => {
          const submits = replayFileSnapshots
            .map((s, i) => (s.is_submit || s.trigger_source === 'submit' ? i : -1))
            .filter((i) => i >= 0);
          if (submits.length === 0) return prev;
          return submits.find((idxS) => idxS > prev) ?? submits[0];
        });
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [replayData, replayFileSnapshots, replayVerifiedPasteSnapIds]);

  const uniqueQuestions = run(() => {
    const map = new Map<string, string>();
    for (const row of studentSignals) map.set(row.question_id, row.qid);
    for (const row of pairs) map.set(row.question_id, row.qid);
    for (const row of errorHeatmap) map.set(row.question_id, row.qid);
    return [...map.entries()];
  });

  const questionHasReference = run(() => {
    const set = new Set<string>();
    for (const r of questionReferences) set.add(r.question_id);
    return set;
  });

  const pairsByQuestionUser = run(() => {
    const map = new Map<string, StaffMatchedPeerInput[]>();
    for (const p of pairs) {
      if (p.is_suppressed) continue;
      const keyA = `${p.question_id}:${p.user_id_a}`;
      const listA = map.get(keyA) ?? [];
      listA.push({
        pairId: p.id,
        peerName: formatStudentName(p.user_id_b, p.name_b, p.uid_b),
        astSimilarity: p.ast_similarity,
        containment: p.containment,
        sharedFpCount: p.shared_fp_count,
        timeGapSeconds: p.time_gap_seconds,
        sharedBugSignal: p.shared_bug_signal,
      });
      map.set(keyA, listA);

      const keyB = `${p.question_id}:${p.user_id_b}`;
      const listB = map.get(keyB) ?? [];
      listB.push({
        pairId: p.id,
        peerName: formatStudentName(p.user_id_a, p.name_a, p.uid_a),
        astSimilarity: p.ast_similarity,
        containment: p.containment,
        sharedFpCount: p.shared_fp_count,
        timeGapSeconds: p.time_gap_seconds,
        sharedBugSignal: p.shared_bug_signal,
      });
      map.set(keyB, listB);
    }
    return map;
  });

  const getSignalCollusionRole = (sig: StudentSignalRow): CollusionRoleEvidence | null => {
    const raw = sig.process_metrics_json.collusion_role;
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<CollusionRoleEvidence>;
    if (!r.role || r.role === 'none') return null;
    return raw as CollusionRoleEvidence;
  };

  const buildRowSummary = (sig: StudentSignalRow) => {
    const factors = getSignalFactors(sig);
    const roleEv = getSignalCollusionRole(sig);
    const collusionPeerNameResolved = roleEv?.peer_user_id
      ? formatStudentName(
          roleEv.peer_user_id,
          roleEv.peer_name,
          roleEv.peer_uid ?? roleEv.peer_user_id,
        )
      : null;
    return buildStaffCaseSummary({
      riskScore: sig.risk_score,
      submissionScore: sig.submission_score,
      craftVerified: sig.craft_verified,
      craftIneligibleReason: sig.craft_ineligible_reason,
      totalTypedChars: sig.total_typed_chars,
      totalPastedChars: sig.total_pasted_chars,
      maxSinglePasteChars: sig.max_single_paste_chars,
      snapshotCount: sig.snapshot_count,
      terminalRuns: sig.terminal_runs,
      terminalSuspiciousCmds: sig.terminal_suspicious_cmds,
      unexplainedChars: sig.unexplained_chars,
      activeSolveSeconds: sig.active_solve_seconds,
      maxSimilarity: sig.max_similarity,
      solutionSimilarity: sig.solution_similarity,
      aiCanarySimilarity: sig.ai_canary_similarity,
      crossTermSimilarity: sig.cross_term_similarity,
      crossTermIsSelf: sig.cross_term_match_json?.is_self_match,
      crossTermLabel: sig.cross_term_match_json?.course_instance_name ?? null,
      foreignWatermarkUids: sig.foreign_watermark_uids,
      codeLines: sig.stylometry_json.code_lines,
      factorCodes: factors.map((f) => f.code),
      processMetrics: sig.process_metrics_json,
      driftScore: sig.drift_score,
      matchedPeers: pairsByQuestionUser.get(`${sig.question_id}:${sig.user_id}`) ?? [],
      collusionPeerNameResolved,
    });
  };

  const quickPresetCounts = run(() => {
    const scoped =
      questionFilter === 'all'
        ? studentSignals
        : studentSignals.filter((s) => s.question_id === questionFilter);
    return {
      all: scoped.length,
      urgent: scoped.filter((s) => s.risk_score >= 35 && s.review_status === 'unreviewed').length,
      copiers: scoped.filter((s) => getSignalCollusionRole(s)?.role === 'probable_copier').length,
      sources: scoped.filter((s) => getSignalCollusionRole(s)?.role === 'probable_source').length,
      paste: scoped.filter(
        (s) =>
          (s.total_pasted_chars >= 60 &&
            s.process_metrics_json.self_copy_verified_clean !== true) ||
          s.process_metrics_json.post_pass_novel_dump === true,
      ).length,
      peers: scoped.filter(
        (s) => (pairsByQuestionUser.get(`${s.question_id}:${s.user_id}`)?.length ?? 0) > 0,
      ).length,
      syllabus: scoped.filter((s) => s.craft_ineligible_reason === 'syllabus_violation').length,
      kudos: scoped.filter(
        (s) => s.risk_score < 20 && (s.submission_score ?? 0) >= 0.9999 && s.craft_verified,
      ).length,
      reviewed: scoped.filter((s) => s.review_status !== 'unreviewed').length,
    };
  });

  const normalizedSignalSearch = signalSearchQuery.trim().toLowerCase();
  const filteredSignals = studentSignals
    .filter((s) => {
      if (questionFilter !== 'all' && s.question_id !== questionFilter) return false;
      if (s.risk_score < minRiskFilter) return false;
      if (passedOnlyFilter && (s.submission_score ?? 0) < 0.5) return false;
      if (kudosOnlyFilter && (s.risk_score >= 35 || (s.submission_score ?? 0) < 0.8)) {
        return false;
      }
      if (signalReviewFilter !== 'all' && s.review_status !== signalReviewFilter) return false;
      if (quickPreset === 'urgent' && !(s.risk_score >= 35 && s.review_status === 'unreviewed')) {
        return false;
      }
      if (quickPreset === 'copiers' && getSignalCollusionRole(s)?.role !== 'probable_copier') {
        return false;
      }
      if (quickPreset === 'sources' && getSignalCollusionRole(s)?.role !== 'probable_source') {
        return false;
      }
      if (
        quickPreset === 'paste' &&
        !(
          (s.total_pasted_chars >= 60 &&
            s.process_metrics_json.self_copy_verified_clean !== true) ||
          s.process_metrics_json.post_pass_novel_dump === true
        )
      ) {
        return false;
      }
      if (
        quickPreset === 'peers' &&
        (pairsByQuestionUser.get(`${s.question_id}:${s.user_id}`)?.length ?? 0) === 0
      ) {
        return false;
      }
      if (quickPreset === 'syllabus' && s.craft_ineligible_reason !== 'syllabus_violation') {
        return false;
      }
      if (
        quickPreset === 'kudos' &&
        !(s.risk_score < 20 && (s.submission_score ?? 0) >= 0.9999 && s.craft_verified)
      ) {
        return false;
      }
      if (quickPreset === 'reviewed' && s.review_status === 'unreviewed') {
        return false;
      }
      if (normalizedSignalSearch) {
        const displayName = formatStudentName(s.user_id, s.user_name, s.uid).toLowerCase();
        const displayUid = formatStudentUid(s.user_id, s.uid).toLowerCase();
        const qid = s.qid.toLowerCase();
        if (
          !displayName.includes(normalizedSignalSearch) &&
          !displayUid.includes(normalizedSignalSearch) &&
          !qid.includes(normalizedSignalSearch)
        ) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      if (signalSortBy === 'risk_asc') return a.risk_score - b.risk_score;
      if (signalSortBy === 'paste_desc') return b.total_pasted_chars - a.total_pasted_chars;
      return b.risk_score - a.risk_score;
    });

  // Student-level rollup across all questions in this assessment
  const studentRollups = run(() => {
    const map = new Map<
      string,
      {
        user_id: string;
        uid: string;
        user_name: string | null;
        questionCount: number;
        craftVerifiedCount: number;
        flagged40Count: number;
        highRiskCount: number;
        maxRisk: number;
        sumRisk: number;
        totalTyped: number;
        totalPasted: number;
        unreviewedCount: number;
        confirmedCount: number;
      }
    >();
    for (const s of filteredSignals) {
      const cur = map.get(s.user_id) ?? {
        user_id: s.user_id,
        uid: s.uid,
        user_name: s.user_name,
        questionCount: 0,
        craftVerifiedCount: 0,
        flagged40Count: 0,
        highRiskCount: 0,
        maxRisk: 0,
        sumRisk: 0,
        totalTyped: 0,
        totalPasted: 0,
        unreviewedCount: 0,
        confirmedCount: 0,
      };
      cur.questionCount += 1;
      if (s.craft_verified) cur.craftVerifiedCount += 1;
      if (s.risk_score >= 40) cur.flagged40Count += 1;
      if (s.risk_score >= 65) cur.highRiskCount += 1;
      if (s.risk_score > cur.maxRisk) cur.maxRisk = s.risk_score;
      cur.sumRisk += s.risk_score;
      cur.totalTyped += s.total_typed_chars;
      cur.totalPasted += s.total_pasted_chars;
      if (s.review_status === 'unreviewed' && s.risk_score >= 35) cur.unreviewedCount += 1;
      if (s.review_status === 'confirmed') cur.confirmedCount += 1;
      map.set(s.user_id, cur);
    }
    return [...map.values()].sort(
      (a, b) =>
        b.highRiskCount - a.highRiskCount ||
        b.flagged40Count - a.flagged40Count ||
        b.maxRisk - a.maxRisk,
    );
  });

  const normalizedPairSearch = pairSearchQuery.trim().toLowerCase();
  const filteredPairs = pairs
    .filter((p) => {
      if (questionFilter !== 'all' && p.question_id !== questionFilter) return false;
      if (reviewFilter !== 'all' && p.review_status !== reviewFilter) return false;
      if (normalizedPairSearch) {
        const aName = formatStudentName(p.user_id_a, p.name_a, p.uid_a).toLowerCase();
        const bName = formatStudentName(p.user_id_b, p.name_b, p.uid_b).toLowerCase();
        const qid = p.qid.toLowerCase();
        if (
          !aName.includes(normalizedPairSearch) &&
          !bName.includes(normalizedPairSearch) &&
          !qid.includes(normalizedPairSearch)
        ) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      if (pairSortBy === 'containment_desc') return b.containment - a.containment;
      if (pairSortBy === 'gap_asc') {
        return (a.time_gap_seconds ?? 1e9) - (b.time_gap_seconds ?? 1e9);
      }
      return b.ast_similarity - a.ast_similarity;
    });

  const handleStartAsyncAnalysis = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setStartingRun(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'run_analysis',
          threshold_pct: thresholdPct,
          max_df_pct: maxDfPct,
        }),
      });
      if (!res.ok) throw new Error('شروع تحلیل ناموفق بود.');
      const data: { run_id: string } = await res.json();
      setLiveRun({
        id: data.run_id,
        status: 'running',
        summary_json: {},
        created_at: new Date().toISOString(),
      });
    } catch {
      // Fallback to full page reload
      window.location.reload();
    } finally {
      setStartingRun(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'save_assessment_integrity_settings',
          is_baseline: isBaseline,
          scoring_preset: scoringPreset,
          auto_analysis_enabled: autoAnalysisEnabled,
          require_verified_craft_for_crowns: requireVerifiedCraftForCrowns,
          allowed_constructs: allowedConstructs,
          disallowed_constructs: disallowedConstructs,
          question_construct_overrides: questionConstructOverrides,
        }),
      });
      if (res.ok) {
        setShowSettingsModal(false);
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddQuestionReference = async () => {
    if (!newRefQuestionId || !newRefLabel.trim() || !newRefCode.trim()) return;
    setSavingRef(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'save_question_reference',
          question_id: newRefQuestionId,
          kind: newRefKind,
          label: newRefLabel.trim(),
          code_text: newRefCode,
        }),
      });
      if (res.ok) {
        const data: { id: string } = await res.json();
        const qOpt = questionOptions.find((q) => q.question_id === newRefQuestionId);
        setQuestionReferences((prev) => [
          ...prev,
          {
            id: data.id,
            question_id: newRefQuestionId,
            qid: qOpt?.qid ?? newRefQuestionId,
            kind: newRefKind,
            label: newRefLabel.trim(),
            code_text: newRefCode,
            updated_at: new Date().toISOString(),
          },
        ]);
        setNewRefLabel('');
        setNewRefCode('');
      }
    } finally {
      setSavingRef(false);
    }
  };

  const handleDeleteQuestionReference = async (refId: string) => {
    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        __csrf_token: csrfToken,
        __action: 'delete_question_reference',
        reference_id: refId,
      }),
    });
    if (res.ok) {
      setQuestionReferences((prev) => prev.filter((r) => r.id !== refId));
    }
  };

  const openSignalReview = (sig: StudentSignalRow) => {
    setReviewingSignal(sig);
    setSigReviewStatus(sig.review_status);
    setSigReviewNotes(sig.reviewer_notes ?? '');
  };

  const saveSignalReview = async () => {
    if (!reviewingSignal) return;
    setSavingSignalReview(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'review_signal',
          signal_id: reviewingSignal.id,
          review_status: sigReviewStatus,
          reviewer_notes: sigReviewNotes,
        }),
      });
      if (res.ok) {
        const resData: {
          craft_verified?: boolean | null;
          craft_ineligible_reason?: string | null;
        } = await res.json().catch(() => ({}));
        setSignals((prev) =>
          prev.map((s) =>
            s.id === reviewingSignal.id
              ? {
                  ...s,
                  review_status: sigReviewStatus,
                  review_stale: false,
                  reviewer_notes: sigReviewNotes.trim() || null,
                  ...(resData.craft_verified != null
                    ? {
                        craft_verified: resData.craft_verified,
                        craft_ineligible_reason: resData.craft_ineligible_reason ?? null,
                      }
                    : {}),
                }
              : s,
          ),
        );
        setReviewingSignal(null);
      }
    } finally {
      setSavingSignalReview(false);
    }
  };

  const openPairDiff = async (pairId: string) => {
    setDiffLoading(true);
    setDiffError(null);
    setDiffData(null);
    setDiffFileIdxA(0);
    setDiffFileIdxB(0);
    try {
      const res = await fetch(`${baseUrl}/pair/${pairId}.json`);
      if (!res.ok) throw new Error('دریافت کدهای این جفت ناموفق بود.');
      const data: PairDiffResponse = await res.json();
      setDiffData(data);
      setReviewStatus(data.review_status);
      setReviewerNotes(data.reviewer_notes ?? '');
    } catch (err: unknown) {
      setDiffError(err instanceof Error ? err.message : 'خطا در دریافت داده‌ها');
    } finally {
      setDiffLoading(false);
    }
  };

  const savePairReview = async () => {
    if (!diffData) return;
    setSavingReview(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: 'review_pair',
          __csrf_token: csrfToken,
          pair_id: diffData.id,
          review_status: reviewStatus,
          reviewer_notes: reviewerNotes,
        }),
      });
      if (!res.ok) throw new Error('ثبت وضعیت بررسی ناموفق بود.');
      setPairs((prev) =>
        prev.map((p) =>
          p.id === diffData.id
            ? {
                ...p,
                review_status: reviewStatus,
                review_stale: false,
                reviewer_notes: reviewerNotes || null,
              }
            : p,
        ),
      );
      setDiffData((prev) =>
        prev
          ? {
              ...prev,
              review_status: reviewStatus,
              review_stale: false,
              reviewer_notes: reviewerNotes || null,
            }
          : null,
      );
    } catch (err: unknown) {
      setDiffError(err instanceof Error ? err.message : 'خطا در ثبت بررسی');
    } finally {
      setSavingReview(false);
    }
  };

  const openWorkspaceReplay = async (
    workspaceId: string,
    label: string,
    signal: StudentSignalRow | null = null,
    userMeta: { userId: string; userName: string | null; uid: string; qid: string } | null = null,
  ) => {
    setReplayTitle(label);
    setReplayUser(
      userMeta ??
        (signal
          ? {
              userId: signal.user_id,
              userName: signal.user_name,
              uid: signal.uid,
              qid: signal.qid,
            }
          : null),
    );
    setReplaySignal(signal);
    setReplaySessionIdx(null);
    setReplaySmartSkip(false);
    setReplayLoading(true);
    setReplayError(null);
    setReplayData(null);
    setReplayFile('');
    setReplayIndex(0);
    setIsPlaying(false);
    try {
      const res = await fetch(`${baseUrl}/workspace/${workspaceId}/replay.json`);
      if (!res.ok) throw new Error('دریافت تاریخچه کدنویسی ناموفق بود.');
      const data: ReplayResponse = await res.json();
      setReplayData(data);
      const firstFile =
        data.snapshots.find((s) => s.file_name.endsWith('vscode_solution.py'))?.file_name ??
        (data.snapshots.length > 0 ? data.snapshots[0].file_name : '');
      setReplayFile(firstFile);
      const fileSnaps = firstFile
        ? data.snapshots.filter((s) => s.file_name === firstFile)
        : data.snapshots;
      setReplayIndex(Math.max(0, fileSnaps.length - 1));
    } catch (err: unknown) {
      setReplayError(err instanceof Error ? err.message : 'خطا در دریافت تاریخچه کدنویسی');
    } finally {
      setReplayLoading(false);
    }
  };

  const submitQuickSignalVerdictFromReplay = async (status: SignalReviewStatus) => {
    if (!replaySignal) return;
    setReplayVerdictSaving(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'review_signal',
          signal_id: replaySignal.id,
          review_status: status,
          reviewer_notes: replaySignal.reviewer_notes ?? '',
        }),
      });
      if (res.ok) {
        const resData: {
          craft_verified?: boolean | null;
          craft_ineligible_reason?: string | null;
        } = await res.json().catch(() => ({}));
        const patchSignal = (s: StudentSignalRow): StudentSignalRow =>
          s.id === replaySignal.id
            ? {
                ...s,
                review_status: status,
                review_stale: false,
                ...(resData.craft_verified != null
                  ? {
                      craft_verified: resData.craft_verified,
                      craft_ineligible_reason: resData.craft_ineligible_reason ?? null,
                    }
                  : {}),
              }
            : s;
        setSignals((prev) => prev.map(patchSignal));
        setReplaySignal((prev) => (prev ? patchSignal(prev) : null));
        setReviewingSignal((prev) => (prev && prev.id === replaySignal.id ? patchSignal(prev) : prev));
        setActionToast({
          variant: 'success',
          text: `وضعیت پرونده به «${SIGNAL_REVIEW_LABELS[status].label}» به‌روزرسانی شد.`,
        });
      }
    } finally {
      setReplayVerdictSaving(false);
    }
  };

  const openReferenceDiff = async (submissionId: string) => {
    setRefDiffLoading(true);
    setRefDiffError(null);
    setRefDiffData(null);
    setSelectedRefIdx(0);
    setRefStudentFileIdx(0);
    try {
      const res = await fetch(`${baseUrl}/submission/${submissionId}/reference_diff.json`);
      if (!res.ok) throw new Error('دریافت مقایسه با کد مرجع ناموفق بود.');
      const data: ReferenceDiffResponse = await res.json();
      setRefDiffData(data);
    } catch (err: unknown) {
      setRefDiffError(err instanceof Error ? err.message : 'خطا در دریافت مقایسه با کد مرجع');
    } finally {
      setRefDiffLoading(false);
    }
  };

  const openClusterTimeline = async (questionId: string, clusterId: number) => {
    setClusterTimelineLoading(true);
    setClusterTimelineError(null);
    setClusterTimeline(null);
    try {
      const res = await fetch(`${baseUrl}/cluster/${questionId}/${clusterId}/timeline.json`);
      if (!res.ok) throw new Error('دریافت تایم‌لاین خوشه ناموفق بود.');
      const data: ClusterTimelineResponse = await res.json();
      setClusterTimeline(data);
    } catch (err: unknown) {
      setClusterTimelineError(err instanceof Error ? err.message : 'خطا در دریافت تایم‌لاین خوشه');
    } finally {
      setClusterTimelineLoading(false);
    }
  };

  const handleToggleBaseline = async () => {
    setSavingBaseline(true);
    try {
      const next = !isBaseline;
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: 'toggle_baseline',
          __csrf_token: csrfToken,
          is_baseline: next,
        }),
      });
      if (res.ok) setIsBaseline(next);
    } finally {
      setSavingBaseline(false);
    }
  };

  const handleSyncedDiffScroll = (source: 'a' | 'b') => {
    if (!syncScroll) return;
    if (scrollingPaneRef.current && scrollingPaneRef.current !== source) return;
    const srcEl = source === 'a' ? diffScrollARef.current : diffScrollBRef.current;
    const dstEl = source === 'a' ? diffScrollBRef.current : diffScrollARef.current;
    if (!srcEl || !dstEl) return;
    scrollingPaneRef.current = source;
    const srcMax = Math.max(1, srcEl.scrollHeight - srcEl.clientHeight);
    const dstMax = Math.max(1, dstEl.scrollHeight - dstEl.clientHeight);
    dstEl.scrollTop = (srcEl.scrollTop / srcMax) * dstMax;
    window.requestAnimationFrame(() => {
      scrollingPaneRef.current = null;
    });
  };

  const toggleWhitelistPair = async (
    userIdA: string,
    userIdB: string,
    explicitReason?: string,
    explicitScope?: 'assessment' | 'course_instance',
  ) => {
    const key = canonicalPairKey(userIdA, userIdB);
    const isCurrentlyWhitelisted = whitelistedKeys.has(key);
    const reasonText = (explicitReason ?? whitelistReason).trim() || 'همکاری مجاز (تأیید استاد)';
    const scope = explicitScope ?? whitelistScope;
    setWhitelistSaving(true);
    setActionToast(null);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: isCurrentlyWhitelisted ? 'remove_whitelist_pair' : 'whitelist_pair',
          __csrf_token: csrfToken,
          user_id_a: userIdA,
          user_id_b: userIdB,
          reason: reasonText,
          scope,
        }),
      });
      if (!res.ok) {
        setActionToast({ variant: 'danger', text: 'ثبت یا حذف لیست سفید ناموفق بود.' });
        return;
      }
      if (isCurrentlyWhitelisted) {
        setWhitelistedPairs((prev) =>
          prev.filter((w) => canonicalPairKey(w.user_id_a, w.user_id_b) !== key),
        );
        setPairs((prev) =>
          prev.map((p) =>
            canonicalPairKey(p.user_id_a, p.user_id_b) === key ? { ...p, is_suppressed: false } : p,
          ),
        );
        setActionToast({ variant: 'success', text: 'جفت از لیست سفید همکاری مجاز حذف شد.' });
      } else {
        const samplePair = pairs.find((p) => canonicalPairKey(p.user_id_a, p.user_id_b) === key);
        const sigA = studentSignals.find((s) => s.user_id === userIdA);
        const sigB = studentSignals.find((s) => s.user_id === userIdB);
        setWhitelistedPairs((prev) => [
          {
            id: `${Date.now()}`,
            user_id_a: userIdA,
            uid_a: samplePair?.uid_a ?? sigA?.uid ?? userIdA,
            name_a: samplePair?.name_a ?? sigA?.user_name ?? null,
            user_id_b: userIdB,
            uid_b: samplePair?.uid_b ?? sigB?.uid ?? userIdB,
            name_b: samplePair?.name_b ?? sigB?.user_name ?? null,
            reason: reasonText,
            assessment_id: scope === 'assessment' ? 'current' : null,
            scope,
            created_by_name: null,
            created_at: new Date().toISOString(),
          },
          ...prev.filter((w) => canonicalPairKey(w.user_id_a, w.user_id_b) !== key),
        ]);
        setPairs((prev) =>
          prev.map((p) =>
            canonicalPairKey(p.user_id_a, p.user_id_b) === key ? { ...p, is_suppressed: true } : p,
          ),
        );
        setDiffData((prev) =>
          prev && canonicalPairKey(prev.user_id_a, prev.user_id_b) === key
            ? { ...prev, is_suppressed: true }
            : prev,
        );
        setWhitelistReason('');
        setActionToast({
          variant: 'success',
          text:
            scope === 'course_instance'
              ? 'جفت به لیست سفید کل ترم اضافه و از ریسک مستثنی شد.'
              : 'جفت به لیست سفید این تکلیف اضافه و مستثنی شد.',
        });
      }
    } catch {
      setActionToast({ variant: 'danger', text: 'خطا در ارتباط با سرور هنگام تغییر لیست سفید.' });
    } finally {
      setWhitelistSaving(false);
    }
  };

  const openOralDefense = async (submissionId: string, userId?: string) => {
    setOralLoading(true);
    setOralError(null);
    setOralData(null);
    setOralUserId(
      userId ?? studentSignals.find((s) => s.submission_id === submissionId)?.user_id ?? null,
    );
    setOralCopied(false);
    setExpandedExpectedAnswers({});
    try {
      const res = await fetch(`${baseUrl}/submission/${submissionId}/oral_questions.json`);
      if (!res.ok) throw new Error('تولید سوالات دفاع شفاهی ناموفق بود.');
      const data: OralDefenseResponse = await res.json();
      setOralData(data);
    } catch (err: unknown) {
      setOralError(err instanceof Error ? err.message : 'خطا در تولید سوالات دفاع شفاهی');
    } finally {
      setOralLoading(false);
    }
  };

  const handleCopyAllOral = async () => {
    if (!oralData) return;
    const text = oralData.questions
      .map(
        (q, idx) =>
          `${idx + 1}. [${q.file_name ?? 'code'}:${q.line}] ${q.question}${
            q.expected_answer ? `\n   انتظار: ${q.expected_answer}` : ''
          }`,
      )
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setOralCopied(true);
      window.setTimeout(() => setOralCopied(false), 2000);
    } catch {
      setActionToast({ variant: 'danger', text: 'کپی به کلیپ‌بورد در این مرورگر مجاز نبود.' });
    }
  };

  const handleQuickVerdictFromOral = async (
    submissionId: string,
    status: 'oral_invited' | 'cleared' | 'confirmed',
  ) => {
    const targetSignal = studentSignals.find((s) => s.submission_id === submissionId);
    if (!targetSignal) return;
    setOralVerdictSaving(true);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          __csrf_token: csrfToken,
          __action: 'review_signal',
          signal_id: targetSignal.id,
          review_status: status,
          reviewer_notes: targetSignal.reviewer_notes ?? undefined,
        }),
      });
      if (res.ok) {
        setSignals((prev) =>
          prev.map((s) =>
            s.id === targetSignal.id ? { ...s, review_status: status, review_stale: false } : s,
          ),
        );
        setActionToast({
          variant: 'success',
          text: `وضعیت پرونده به «${SIGNAL_REVIEW_LABELS[status].label}» تغییر یافت.`,
        });
      }
    } finally {
      setOralVerdictSaving(false);
    }
  };

  const handleAwardKudos = async (
    submissionId: string,
    kudosType: 'clean_code' | 'creative_solution',
    customNote: string,
  ) => {
    const noteText = customNote.trim();
    if (noteText.length < 3) {
      setKudosModalError('لطفاً دلیل دقیق تحسین (حداقل ۳ کاراکتر) را بنویسید.');
      return;
    }
    setKudosModalError(null);
    setAwardingKudosId(submissionId);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: 'award_kudos',
          __csrf_token: csrfToken,
          submission_id: submissionId,
          kudos_type: kudosType,
          note: noteText,
        }),
      });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        kudos_type?: 'clean_code' | 'creative_solution';
        note?: string;
        awarded_by_name?: string | null;
        created_at?: string;
      } | null;
      if (res.ok && payload?.ok) {
        const sig = studentSignals.find((s) => s.submission_id === submissionId);
        setAwardedKudosList((prev) => [
          {
            submission_id: submissionId,
            student_user_id: sig?.user_id ?? '',
            kudos_type: payload.kudos_type ?? kudosType,
            note: payload.note ?? noteText,
            awarded_by_name: payload.awarded_by_name ?? null,
            created_at: payload.created_at ?? new Date().toISOString(),
          },
          ...prev.filter((k) => k.submission_id !== submissionId),
        ]);
        setKudosModalTarget(null);
        setActionToast({ variant: 'success', text: 'نشان تحسین و دلیل آن ثبت شد.' });
      } else {
        setKudosModalError(payload?.error ?? 'خطا در ثبت نشان تحسین.');
      }
    } finally {
      setAwardingKudosId(null);
    }
  };

  const handleRevokeKudos = async (submissionId: string) => {
    setAwardingKudosId(submissionId);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: 'revoke_clean_code_kudos',
          __csrf_token: csrfToken,
          submission_id: submissionId,
        }),
      });
      if (res.ok) {
        setAwardedKudosList((prev) => prev.filter((k) => k.submission_id !== submissionId));
        setActionToast({ variant: 'success', text: 'نشان تشویق کد اصیل لغو شد.' });
      }
    } finally {
      setAwardingKudosId(null);
    }
  };

  const handleDecodeWatermark = async () => {
    setWatermarkLoading(true);
    setWatermarkError(null);
    setWatermarkUsers(null);
    try {
      const res = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          __action: 'decode_watermark',
          __csrf_token: csrfToken,
          text: watermarkText,
        }),
      });
      if (!res.ok) throw new Error('بررسی واترمارک ناموفق بود.');
      const data: { users: WatermarkUser[] } = await res.json();
      setWatermarkUsers(data.users);
    } catch (err: unknown) {
      setWatermarkError(err instanceof Error ? err.message : 'خطا در رمزگشایی واترمارک');
    } finally {
      setWatermarkLoading(false);
    }
  };

  const strategiesByQuestion = parseStrategiesMap(latestRun?.summary_json.strategies);
  const massConvergenceAlerts: MassConvergenceAlert[] = Array.isArray(
    latestRun?.summary_json.mass_convergence_alerts,
  )
    ? (latestRun.summary_json.mass_convergence_alerts as MassConvergenceAlert[])
    : [];
  const legacyArchiveCount = Number(latestRun?.summary_json.legacy_archive_count ?? 0);
  const suppressedPairsCount = Number(latestRun?.summary_json.suppressed_pairs ?? 0);

  const highRiskCount = signals.filter(
    (s) => s.risk_score >= 65 && s.review_status !== 'cleared',
  ).length;
  const mediumRiskCount = signals.filter(
    (s) => s.risk_score >= 35 && s.risk_score < 65 && s.review_status !== 'cleared',
  ).length;
  const flaggedPairsCount = Number(latestRun?.summary_json.flagged_pairs ?? pairs.length);
  const totalAnalyzed = Number(latestRun?.summary_json.total_submissions ?? studentSignals.length);
  const droppedCommonFps = Number(latestRun?.summary_json.dropped_common_fps ?? 0);
  const skippedShortSubs = Number(latestRun?.summary_json.skipped_short_submissions ?? 0);
  const carriedOverReviews = Number(latestRun?.summary_json.carried_over_reviews ?? 0);

  const totalFlaggedTargets =
    signals.filter((s) => s.risk_score >= 35).length + pairs.filter((p) => !p.is_suppressed).length;
  const reviewedTargets =
    signals.filter((s) => s.risk_score >= 35 && s.review_status !== 'unreviewed').length +
    pairs.filter((p) => !p.is_suppressed && p.review_status !== 'unreviewed').length;
  const triagePct =
    totalFlaggedTargets > 0 ? Math.round((reviewedTargets / totalFlaggedTargets) * 100) : 100;

  const csvQueryParams = new URLSearchParams({
    persian: '1',
    ...(blindMode ? { blind: '1' } : {}),
    ...(questionFilter !== 'all' ? { question_id: questionFilter } : {}),
    ...(minRiskFilter > 0 ? { min_risk: String(minRiskFilter) } : {}),
    ...(signalReviewFilter !== 'all' ? { review_status: signalReviewFilter } : {}),
  });

  return (
    <div dir="rtl" className="sh-integrity-page">
      {actionToast && (
        <Alert
          className="py-2 small mb-3"
          variant={actionToast.variant}
          dismissible
          onClose={() => setActionToast(null)}
        >
          {actionToast.text}
        </Alert>
      )}
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-3">
        <div>
          <h1 className="h4 mb-1">یکپارچگی، ضدتقلب و تحلیل تکلیف</h1>
          <div className="text-muted small d-flex flex-wrap align-items-center gap-2">
            <span>{assessmentTitle}</span>
            {latestRun && (
              <span>
                — آخرین تحلیل ({TRIGGER_SOURCE_LABELS[latestRun.trigger_source ?? 'manual']}):{' '}
                {new Date(latestRun.completed_at ?? latestRun.created_at).toLocaleString('fa-IR')}{' '}
                (آستانه تشابه: {latestRun.threshold_pct}٪)
              </span>
            )}
            {pendingNewSubmissionsCount > 0 ? (
              <Badge bg="warning" text="dark">
                {pendingNewSubmissionsCount} ارسال جدید در صف تحلیل خودکار
              </Badge>
            ) : (
              autoAnalysisEnabled && (
                <Badge bg="success-subtle" text="success">
                  به‌روز (تحلیل خودکار فعال)
                </Badge>
              )
            )}
          </div>
        </div>

        <form
          method="POST"
          className="d-flex flex-wrap align-items-center gap-2"
          onSubmit={(e) => void handleStartAsyncAnalysis(e)}
        >
          <input type="hidden" name="__csrf_token" value={csrfToken} />
          <input type="hidden" name="__action" value="run_analysis" />
          <Form.Select
            size="sm"
            name="threshold_pct"
            aria-label="آستانه تشابه AST"
            style={{ width: 'auto' }}
            value={thresholdPct}
            onChange={(e) => setThresholdPct(Number(e.target.value))}
          >
            <option value={70}>آستانه تشابه: ۷۰٪</option>
            <option value={75}>آستانه تشابه: ۷۵٪ (پیش‌فرض)</option>
            <option value={80}>آستانه تشابه: ۸۰٪</option>
            <option value={85}>آستانه تشابه: ۸۵٪</option>
          </Form.Select>
          <Form.Select
            size="sm"
            name="max_df_pct"
            aria-label="فیلتر الگوهای مشترک کلاس (IDF)"
            style={{ width: 'auto' }}
            value={maxDfPct}
            onChange={(e) => setMaxDfPct(Number(e.target.value))}
          >
            <option value={30}>فیلتر الگوی مشترک: ۳۰٪ (سخت‌گیرانه)</option>
            <option value={45}>فیلتر الگوی مشترک: ۴۵٪ (پیش‌فرض)</option>
            <option value={60}>فیلتر الگوی مشترک: ۶۰٪</option>
            <option value={100}>فیلتر الگوی مشترک: خاموش</option>
          </Form.Select>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={startingRun || liveRun?.status === 'running'}
          >
            <i className="bi bi-shield-check me-1" aria-hidden="true" />
            {liveRun?.status === 'running' ? 'در حال تحلیل...' : 'اجرای تحلیل جدید'}
          </Button>
          {canEdit && (
            <Button
              type="button"
              variant="outline-secondary"
              size="sm"
              onClick={() => setShowSettingsModal(true)}
            >
              <i className="bi bi-sliders me-1" aria-hidden="true" />
              تنظیمات و قناری AI ({questionReferences.length})
            </Button>
          )}
        </form>
      </div>

      {/* Live async analysis status banner */}
      {liveRun?.status === 'running' && (
        <Alert variant="info" className="d-flex align-items-center gap-2 py-2">
          <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
          <span>
            تحلیل یکپارچگی در پس‌زمینه در حال اجرا است (شروع:{' '}
            {new Date(liveRun.created_at).toLocaleTimeString('fa-IR')}). نتایج قبلی تا پایان تحلیل
            حفظ می‌شوند و صفحه به‌صورت خودکار به‌روزرسانی خواهد شد.
          </span>
        </Alert>
      )}
      {liveRun?.status === 'failed' && (
        <Alert variant="danger" className="py-2 small">
          <strong>آخرین اجرای تحلیل ناموفق بود:</strong>{' '}
          {String(liveRun.summary_json.error ?? 'خطای نامشخص — لطفاً دوباره تلاش کنید.')}
        </Alert>
      )}

      {/* Ethical & pedagogical disclaimer */}
      <div className="border rounded-3 bg-body-tertiary text-body-secondary small py-2 px-3 mb-3">
        <i className="bi bi-info-circle me-1 text-primary" aria-hidden="true" />
        <strong className="text-body">راهنمای آموزشی (Flag &amp; Verify):</strong> سیگنال‌های AI،
        تشابه AST و تغییر سبک هرگز به تنهایی سند قطعی تقلب نیستند و صرفاً برای اولویت‌بندی بررسی
        تاریخچه نگارش و گفت‌وگوی شفاهی کاربرد دارند.
      </div>

      {/* Mass Convergence Alert */}
      {massConvergenceAlerts.length > 0 && (
        <Alert variant="warning" className="py-2 small mb-3">
          <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <div>
              <strong>
                <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />
                هشدار همگرایی جمعی کلاس (Mass Convergence):
              </strong>{' '}
              {massConvergenceAlerts
                .map((a) => {
                  const qLabel =
                    uniqueQuestions.find(([id]) => id === a.question_id)?.[1] ?? a.question_id;
                  return `سوال ${qLabel}: ${a.converged_pct}٪ کلاس (${a.converged_count} از ${a.total_count} نفر) ساختار AST بسیار یکسانی دارند`;
                })
                .join(' | ')}
              . ممکن است پاسخ لو رفته، از یک LLM یکسان گرفته شده یا سوال تک‌راه‌حله باشد.
            </div>
            <Button size="sm" variant="outline-secondary" onClick={() => setMaxDfPct(100)}>
              تنظیم Max-DF روی ۱۰۰٪ برای بررسی دقیق
            </Button>
          </div>
        </Alert>
      )}

      {/* Baseline guidance & v1 archive upgrade hint */}
      {!isBaseline && baselineStatus.analyzed_baseline_assessments === 0 && (
        <div className="border rounded-3 bg-body-tertiary text-body-secondary py-2 px-3 small mb-3">
          <i className="bi bi-geo-alt me-1 text-primary" aria-hidden="true" />
          {baselineStatus.baseline_assessments === 0
            ? 'هنوز هیچ تمرین حضوری به عنوان «لنگر کلاسی (Baseline)» علامت‌گذاری نشده است؛ مقایسه سبک شخصی فعلاً از ارسال‌های سالم قبلی استفاده می‌کند.'
            : 'تمرین لنگر کلاسی علامت‌گذاری شده اما هنوز روی آن تحلیل اجرا نشده است؛ پس از اجرای تحلیل روی آن، پروفایل Baseline فعال می‌شود.'}
        </div>
      )}
      {legacyArchiveCount > 0 && (
        <div className="alert alert-info py-2 px-3 small mb-3">
          <i className="bi bi-archive me-1" aria-hidden="true" />
          {legacyArchiveCount.toLocaleString('fa-IR')} اثرانگشت آرشیو قدیمی (نسخه v1) وجود دارد؛
          برای مقایسه بین‌ترمی با الگوریتم جدید v2، تکالیف ترم قبل را یک بار بازاجرا کنید.
        </div>
      )}

      {/* Summary Cards */}
      <div className="row g-3 mb-4">
        <div className="col-6 col-md-3">
          <div className="card h-100">
            <div className="card-body">
              <div className="text-muted small">ارسال‌های کد بررسی‌شده</div>
              <div className="fs-3 fw-bold sh-tabular">{totalAnalyzed.toLocaleString('fa-IR')}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-danger border-opacity-50 h-100">
            <div className="card-body">
              <div className="text-danger small">
                ریسک بالا <span className="text-nowrap">(≥ ۶۵)</span>
              </div>
              <div className="fs-3 fw-bold text-danger sh-tabular">
                {highRiskCount.toLocaleString('fa-IR')}
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-warning border-opacity-50 h-100">
            <div className="card-body">
              <div className="text-warning-emphasis small">
                ریسک متوسط <span className="text-nowrap">(۳۵ تا ۶۴)</span>
              </div>
              <div className="fs-3 fw-bold text-warning-emphasis sh-tabular">
                {mediumRiskCount.toLocaleString('fa-IR')}
              </div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card h-100">
            <div className="card-body">
              <div className="text-muted small">جفت‌های مشابه AST</div>
              <div className="fs-3 fw-bold sh-tabular">
                {flaggedPairsCount.toLocaleString('fa-IR')}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Triage Progress Bar */}
      {latestRun && totalFlaggedTargets > 0 && (
        <div className="card mb-3">
          <div className="card-body py-2 px-3">
            <div className="d-flex justify-content-between align-items-center small mb-1">
              <span className="fw-semibold">پیشرفت بررسی پرونده‌های نیازمند توجه</span>
              <span className="text-muted sh-tabular">
                {reviewedTargets.toLocaleString('fa-IR')} از{' '}
                {totalFlaggedTargets.toLocaleString('fa-IR')} مورد بررسی شده ({triagePct}٪)
              </span>
            </div>
            <div className="progress" style={{ height: '8px' }}>
              <div
                className={`progress-bar ${triagePct >= 100 ? 'bg-success' : 'bg-primary'}`}
                role="progressbar"
                style={{ width: `${triagePct}%` }}
                aria-valuenow={triagePct}
                aria-valuemin={0}
                aria-valuemax={100}
              />
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Amateur-Friendly TA Guide */}
      <div className="card mb-3 border-primary border-opacity-25">
        <div className="card-header py-2 px-3 d-flex justify-content-between align-items-center bg-body-tertiary">
          <div className="small fw-semibold d-flex align-items-center gap-2">
            <i className="bi bi-compass text-primary" aria-hidden="true" />
            <span>راهنمای سریع بررسی برای TA (شروع از همین‌جا)</span>
          </div>
          <Button
            size="sm"
            variant="outline-secondary"
            className="py-0 px-2"
            onClick={toggleTaGuide}
          >
            {showTaGuide ? 'بستن راهنما' : 'نمایش راهنما'}
          </Button>
        </div>
        {showTaGuide && (
          <div className="card-body py-2 px-3 small">
            <div className="row g-3">
              <div className="col-md-4">
                <div className="fw-semibold mb-1 text-primary-emphasis">۱. از کجا شروع کنم؟</div>
                <div className="text-body-secondary">
                  روی فیلتر <strong>«نیازمند بررسی فوری»</strong> کلیک کنید تا فقط موارد ریسک متوسط
                  و بالای بررسی‌نشده نمایش داده شوند. سپس دکمه <strong>«پرونده و تصمیم»</strong> هر
                  ردیف را بزنید.
                </div>
              </div>
              <div className="col-md-4">
                <div className="fw-semibold mb-1 text-danger-emphasis">
                  ۲. تفاوت تقلب واقعی و مثبت کاذب
                </div>
                <div className="text-body-secondary">
                  <strong>تقلب محتمل:</strong> تایپ خیلی کم + Paste زیاد +{' '}
                  <strong>جهش واقعی سرور بالا</strong>. <strong>معمولاً سالم:</strong> تایپ بالا با جهش
                  کم، یا شباهت روی سوال‌های کوتاه ۵خطی با ۰ Paste.
                </div>
              </div>
              <div className="col-md-4">
                <div className="fw-semibold mb-1 text-success-emphasis">
                  ۳. اثر تصمیم نهایی روی دانشجو
                </div>
                <div className="text-body-secondary">
                  <strong>«تبرئه»</strong> فوراً نشان VS Code و تاج‌های دانشجو را برمی‌گرداند.{' '}
                  <strong>«دعوت به دفاع» / «مشکوک» / «تأیید تخلف»</strong> آن‌ها را قفل می‌کند. همیشه
                  با بازپخش یا مقایسه دو کد مطمئن شوید.
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {latestRun &&
        (droppedCommonFps > 0 ||
          skippedShortSubs > 0 ||
          carriedOverReviews > 0 ||
          suppressedPairsCount > 0) && (
          <div className="d-flex flex-wrap gap-2 mb-3 small">
            {droppedCommonFps > 0 && (
              <Badge bg="secondary-subtle" text="body" className="border fw-normal">
                <i className="bi bi-funnel me-1 text-primary" aria-hidden="true" />
                {droppedCommonFps} الگوی رایج کلاس از تشابه‌سنجی حذف شد
              </Badge>
            )}
            {skippedShortSubs > 0 && (
              <Badge bg="secondary-subtle" text="body" className="border fw-normal">
                <i className="bi bi-scissors me-1 text-secondary" aria-hidden="true" />
                {skippedShortSubs} ارسال خیلی کوتاه از تشابه‌سنجی معاف شد
              </Badge>
            )}
            {carriedOverReviews > 0 && (
              <Badge bg="secondary-subtle" text="body" className="border fw-normal">
                <i className="bi bi-bookmark-check me-1 text-success" aria-hidden="true" />
                وضعیت بررسی {carriedOverReviews} جفت از تحلیل قبلی حفظ شد
              </Badge>
            )}
            {suppressedPairsCount > 0 && (
              <Badge bg="secondary-subtle" text="body" className="border fw-normal">
                <i className="bi bi-shield-minus me-1 text-info" aria-hidden="true" />
                {suppressedPairsCount} جفت لیست‌سفید/تبرئه‌شده از خوشه و ریسک حذف شد
              </Badge>
            )}
          </div>
        )}

      {!latestRun && (
        <Alert variant="info">
          هنوز تحلیل یکپارچگی برای این تکلیف اجرا نشده است. روی دکمه{' '}
          <strong>«اجرای تحلیل جدید»</strong> کلیک کنید تا ارسال‌های کد، تشابه AST، آمار Paste و
          ردپای ساختارهای تدریس‌نشده بررسی شوند.
        </Alert>
      )}

      {/* Global question filter, Blind Review toggle, and CSV exports */}
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-3">
        <div className="d-flex flex-wrap align-items-center gap-3">
          <div className="d-flex align-items-center gap-2">
            <Form.Label htmlFor="integrity-q-filter" className="mb-0 small text-muted">
              فیلتر سوال:
            </Form.Label>
            <Form.Select
              id="integrity-q-filter"
              size="sm"
              style={{ width: 'auto' }}
              value={questionFilter}
              onChange={(e) => setQuestionFilter(e.target.value)}
            >
              <option value="all">همه سوالات</option>
              {uniqueQuestions.map(([qidId, qidLabel]) => (
                <option key={qidId} value={qidId}>
                  {qidLabel}
                </option>
              ))}
            </Form.Select>
          </div>
          <Form.Check
            type="switch"
            id="integrity-blind-mode"
            label="بررسی بدون نام (ناشناس)"
            className="small mb-0"
            checked={blindMode}
            onChange={(e) => setBlindMode(e.target.checked)}
          />
          {canEdit && (
            <Button
              size="sm"
              variant={isBaseline ? 'success' : 'outline-secondary'}
              disabled={savingBaseline}
              title="تکالیف حضوری/کلاسی را به عنوان الگوی سبک واقعی دانشجو علامت‌گذاری کنید تا انحراف تکالیف منزل با آن سنجیده شود"
              onClick={() => void handleToggleBaseline()}
            >
              <i className="bi bi-geo-alt me-1" aria-hidden="true" />
              {isBaseline ? 'الگوی کلاس حضوری فعال است ✓' : 'تنظیم به عنوان الگوی کلاس حضوری'}
            </Button>
          )}
        </div>
        {latestRun && (
          <div className="d-flex flex-wrap gap-2">
            <a
              href={`${baseUrl}/export.csv?${new URLSearchParams({
                ...Object.fromEntries(csvQueryParams.entries()),
                type: 'signals',
              }).toString()}`}
              className="btn btn-sm btn-outline-secondary"
            >
              <i className="bi bi-file-earmark-spreadsheet me-1" aria-hidden="true" />
              خروجی CSV ریسک‌ها
            </a>
            <a
              href={`${baseUrl}/export.csv?${new URLSearchParams({
                ...Object.fromEntries(csvQueryParams.entries()),
                type: 'pairs',
                ...(reviewFilter !== 'all' ? { review_status: reviewFilter } : {}),
              }).toString()}`}
              className="btn btn-sm btn-outline-secondary"
            >
              <i className="bi bi-file-earmark-spreadsheet me-1" aria-hidden="true" />
              خروجی CSV جفت‌ها
            </a>
          </div>
        )}
      </div>

      <Tabs defaultActiveKey="risk" className="mb-3">
        <Tab eventKey="risk" title={`ریسک دانشجویان (${filteredSignals.length})`}>
          <div className="card">
            <div className="card-header d-flex flex-column gap-2">
              <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
                <div className="d-flex align-items-center gap-2">
                  <span className="fw-semibold">صف بررسی ارسال‌های دانشجویان</span>
                  <div className="btn-group btn-group-sm" role="group" aria-label="حالت نمایش">
                    <Button
                      variant={signalViewMode === 'by_question' ? 'primary' : 'outline-secondary'}
                      onClick={() => setSignalViewMode('by_question')}
                    >
                      به تفکیک سوال
                    </Button>
                    <Button
                      variant={signalViewMode === 'by_student' ? 'primary' : 'outline-secondary'}
                      onClick={() => setSignalViewMode('by_student')}
                    >
                      تجمیع دانشجو ({studentRollups.length})
                    </Button>
                  </div>
                </div>
                <div className="d-flex flex-wrap align-items-center gap-2">
                  <Form.Control
                    size="sm"
                    type="search"
                    placeholder="جستجوی دانشجو یا سوال..."
                    aria-label="جستجو در جدول ریسک"
                    style={{ width: '170px' }}
                    value={signalSearchQuery}
                    onChange={(e) => setSignalSearchQuery(e.target.value)}
                  />
                  <Form.Check
                    type="checkbox"
                    id="integrity-passed-only"
                    label="نمره ≥ ۵۰٪"
                    className="small mb-0"
                    checked={passedOnlyFilter}
                    onChange={(e) => setPassedOnlyFilter(e.target.checked)}
                  />
                  <Form.Check
                    type="checkbox"
                    id="integrity-kudos-candidates"
                    label="فقط نامزد تحسین"
                    className="small mb-0"
                    checked={kudosOnlyFilter}
                    onChange={(e) => setKudosOnlyFilter(e.target.checked)}
                  />
                  <Form.Select
                    size="sm"
                    aria-label="مرتب‌سازی"
                    style={{ width: 'auto' }}
                    value={signalSortBy}
                    onChange={(e) =>
                      setSignalSortBy(e.target.value as 'risk_desc' | 'risk_asc' | 'paste_desc')
                    }
                  >
                    <option value="risk_desc">بیشترین ریسک</option>
                    <option value="risk_asc">کمترین ریسک (اصیل‌ترین)</option>
                    <option value="paste_desc">بیشترین Paste</option>
                  </Form.Select>
                  <Form.Select
                    size="sm"
                    aria-label="فیلتر وضعیت بررسی"
                    style={{ width: 'auto' }}
                    value={signalReviewFilter}
                    onChange={(e) => setSignalReviewFilter(e.target.value)}
                  >
                    <option value="all">همه وضعیت‌ها</option>
                    <option value="unreviewed">بررسی‌نشده</option>
                    <option value="oral_invited">دعوت به دفاع</option>
                    <option value="suspicious">مشکوک</option>
                    <option value="confirmed">تأییدشده</option>
                    <option value="cleared">تبرئه‌شده</option>
                  </Form.Select>
                  <Form.Select
                    size="sm"
                    aria-label="فیلتر حداقل ریسک"
                    style={{ width: 'auto' }}
                    value={minRiskFilter}
                    onChange={(e) => setMinRiskFilter(Number(e.target.value))}
                  >
                    <option value={0}>همه سطوح ریسک</option>
                    <option value={35}>ریسک متوسط و بالا (≥ ۳۵)</option>
                    <option value={65}>فقط ریسک بالا (≥ ۶۵)</option>
                  </Form.Select>
                </div>
              </div>
              <div className="d-flex flex-wrap align-items-center gap-1">
                <span className="small text-muted me-1">فیلتر سریع:</span>
                {(
                  [
                    {
                      id: 'all',
                      label: 'همه',
                      count: quickPresetCounts.all,
                      activeVariant: 'primary',
                    },
                    {
                      id: 'urgent',
                      label: 'نیازمند بررسی فوری',
                      count: quickPresetCounts.urgent,
                      activeVariant: 'danger',
                    },
                    {
                      id: 'copiers',
                      label: 'کپی‌کنندگان احتمالی',
                      count: quickPresetCounts.copiers,
                      activeVariant: 'danger',
                    },
                    {
                      id: 'sources',
                      label: 'منابع / اشتراک‌گذاری',
                      count: quickPresetCounts.sources,
                      activeVariant: 'primary',
                    },
                    {
                      id: 'paste',
                      label: 'Paste بالا از بیرون',
                      count: quickPresetCounts.paste,
                      activeVariant: 'warning',
                    },
                    {
                      id: 'peers',
                      label: 'دارای شباهت با هم‌کلاسی',
                      count: quickPresetCounts.peers,
                      activeVariant: 'info',
                    },
                    {
                      id: 'syllabus',
                      label: 'نقض سیلابس',
                      count: quickPresetCounts.syllabus,
                      activeVariant: 'secondary',
                    },
                    {
                      id: 'kudos',
                      label: 'نامزد تحسین کد تمیز',
                      count: quickPresetCounts.kudos,
                      activeVariant: 'success',
                    },
                    {
                      id: 'reviewed',
                      label: 'بررسی‌شده‌ها',
                      count: quickPresetCounts.reviewed,
                      activeVariant: 'dark',
                    },
                  ] as const
                ).map((item) => {
                  const isActive = quickPreset === item.id;
                  const darkText =
                    isActive && (item.activeVariant === 'warning' || item.activeVariant === 'info')
                      ? 'text-dark'
                      : '';
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      size="sm"
                      variant={isActive ? item.activeVariant : 'outline-secondary'}
                      className={`py-0 px-2 ${darkText}`}
                      style={{ fontSize: '0.76rem' }}
                      onClick={() => setQuickPreset(item.id)}
                    >
                      {item.label}{' '}
                      <span className="opacity-75">({item.count.toLocaleString('fa-IR')})</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            {signalViewMode === 'by_student' ? (
              <div className="table-responsive">
                <table className="table table-sm table-hover align-middle mb-0">
                  <thead>
                    <tr>
                      <th>دانشجو</th>
                      <th>بیشینه ریسک</th>
                      <th>میانگین ریسک</th>
                      <th>سوالات پرچم‌دار (≥ ۴۰)</th>
                      <th>نشان VS Code</th>
                      <th>مجموع تایپ / Paste</th>
                      <th>وضعیت بررسی</th>
                      <th>پرونده</th>
                    </tr>
                  </thead>
                  <tbody>
                    {studentRollups.map((st) => (
                      <tr key={st.user_id}>
                        <td>
                          <Button
                            variant="link"
                            className="p-0 text-end fw-semibold text-decoration-none"
                            onClick={() => setDrawerUserId(st.user_id)}
                          >
                            {formatStudentName(st.user_id, st.user_name, st.uid)}
                          </Button>
                          <div className="text-muted small">
                            {formatStudentUid(st.user_id, st.uid)}
                          </div>
                        </td>
                        <td>
                          <RiskBadge score={st.maxRisk} />
                        </td>
                        <td>{Math.round(st.sumRisk / Math.max(1, st.questionCount))}</td>
                        <td>
                          <strong>{st.flagged40Count}</strong> / {st.questionCount}
                          {st.flagged40Count >= 2 && (
                            <Badge bg="warning" text="dark" className="ms-1">
                              الگوی تکراری در {st.flagged40Count} سوال
                            </Badge>
                          )}
                        </td>
                        <td className="small">
                          <Badge bg="success-subtle" text="success">
                            {st.craftVerifiedCount} / {st.questionCount}
                          </Badge>
                        </td>
                        <td className="small">
                          <span className="text-body">{st.totalTyped} تایپ</span> /{' '}
                          <span className={st.totalPasted >= 200 ? 'text-danger fw-semibold' : ''}>
                            {st.totalPasted} Paste
                          </span>
                        </td>
                        <td className="small">
                          {st.confirmedCount > 0 && (
                            <Badge bg="danger" className="me-1">
                              {st.confirmedCount} تأییدشده
                            </Badge>
                          )}
                          {st.unreviewedCount > 0 ? (
                            <Badge bg="secondary">{st.unreviewedCount} بررسی‌نشده</Badge>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td>
                          <Button
                            size="sm"
                            variant="outline-primary"
                            onClick={() => setDrawerUserId(st.user_id)}
                          >
                            پرونده جامع
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-responsive">
                <table className="table table-sm table-hover align-middle mb-0 sh-int-table">
                  <thead>
                    <tr>
                      <th>دانشجو و سوال</th>
                      <th>ریسک و ۴ محور</th>
                      <th>تله‌متری (VS Code و سرور)</th>
                      <th>نقش، تحلیل ساده و اقدام پیشنهادی</th>
                      <th>ابزارهای بررسی و تصمیم</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSignals.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center text-muted py-4">
                          موردی مطابق فیلتر فعلی یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      filteredSignals.map((sig) => {
                        const axes = getSignalAxes(sig);
                        const factors = getSignalFactors(sig);
                        const nextAction = getSignalNextAction(sig);
                        const reviewMeta = SIGNAL_REVIEW_LABELS[sig.review_status];
                        const summary = buildRowSummary(sig);
                        const roleSummary = summary.collusionRoleSummary;
                        const hasRef =
                          questionHasReference.has(sig.question_id) ||
                          sig.solution_similarity >= 50 ||
                          sig.ai_canary_similarity >= 50;
                        const activeSecs = sig.active_solve_seconds ?? sig.solve_seconds;
                        const rowTierClass =
                          sig.risk_score >= 65
                            ? 'sh-int-row-high'
                            : sig.risk_score >= 35
                              ? 'sh-int-row-med'
                              : 'sh-int-row-low';
                        return (
                          <tr key={sig.id} className={rowTierClass}>
                            <td style={{ minWidth: '175px' }}>
                              <Button
                                variant="link"
                                className="p-0 text-end fw-semibold text-decoration-none"
                                title="باز کردن پرونده همه سوالات این دانشجو"
                                onClick={() => setDrawerUserId(sig.user_id)}
                              >
                                {formatStudentName(sig.user_id, sig.user_name, sig.uid)}
                              </Button>
                              <div
                                className="text-muted small text-truncate"
                                style={{ maxWidth: '185px' }}
                              >
                                {formatStudentUid(sig.user_id, sig.uid)}
                              </div>
                              <div className="mt-1 d-flex flex-wrap align-items-center gap-1">
                                <code>{sig.qid}</code>
                                <span className="small text-muted">
                                  {sig.submission_score != null
                                    ? `${Math.round(sig.submission_score * 100)}٪`
                                    : '—'}
                                </span>
                              </div>
                              {(sig.submission_score ?? 0) >= 0.9999 && (
                                <div className="mt-1">
                                  {sig.craft_verified ? (
                                    <Badge
                                      bg="success-subtle"
                                      text="success"
                                      style={{ fontSize: '0.68rem' }}
                                      title="واجد شرایط نشان VS Code و تاج‌های بالای سوال"
                                    >
                                      تأیید VS Code
                                    </Badge>
                                  ) : (
                                    <Badge
                                      bg={
                                        sig.craft_ineligible_reason === 'syllabus_violation'
                                          ? 'warning'
                                          : 'secondary'
                                      }
                                      text={
                                        sig.craft_ineligible_reason === 'syllabus_violation'
                                          ? 'dark'
                                          : undefined
                                      }
                                      style={{ fontSize: '0.68rem' }}
                                      title="نشان VS Code و تاج‌های بالای سوال برای این ارسال فعال نشد"
                                    >
                                      {formatCraftReasonForStaff(sig.craft_ineligible_reason)}
                                    </Badge>
                                  )}
                                </div>
                              )}
                            </td>
                            <td style={{ minWidth: '130px' }}>
                              <div
                                className="d-flex align-items-center gap-1"
                                title={`امتیاز خام: ${sig.raw_risk_score} | ${DATA_COVERAGE_LABELS[sig.data_coverage]}`}
                              >
                                <RiskBadge score={sig.risk_score} />
                                <span
                                  className="badge bg-secondary-subtle text-body border fw-normal"
                                  style={{ fontSize: '0.68rem' }}
                                >
                                  {sig.data_coverage === 'full'
                                    ? 'داده کامل'
                                    : sig.data_coverage === 'partial'
                                      ? 'داده جزئی'
                                      : 'فقط کد'}
                                </span>
                              </div>
                              <div
                                className="d-flex gap-1 mt-1"
                                title={axes
                                  .map(
                                    (a) =>
                                      `${a.label}: ${a.score != null ? `${a.score}٪` : 'ناموجود'}`,
                                  )
                                  .join(' | ')}
                              >
                                {axes.map((a) => (
                                  <span
                                    key={a.key}
                                    style={{
                                      width: '20px',
                                      height: '6px',
                                      borderRadius: '2px',
                                      display: 'inline-block',
                                      backgroundColor:
                                        a.status === 'good'
                                          ? '#198754'
                                          : a.status === 'warn'
                                            ? '#ffc107'
                                            : a.status === 'bad'
                                              ? '#dc3545'
                                              : '#adb5bd',
                                    }}
                                  />
                                ))}
                              </div>
                              {sig.review_status !== 'unreviewed' && (
                                <div className="mt-1">
                                  <Badge
                                    bg={reviewMeta.bg}
                                    text={
                                      reviewMeta.bg === 'warning' || reviewMeta.bg === 'info'
                                        ? 'dark'
                                        : undefined
                                    }
                                  >
                                    {reviewMeta.label}
                                    {sig.review_stale ? ' (ارسال جدید)' : ''}
                                  </Badge>
                                </div>
                              )}
                            </td>
                            <td className="small" style={{ minWidth: '170px' }}>
                              <div>
                                تایپ: <strong>{sig.total_typed_chars}</strong> · اسنپ‌شات:{' '}
                                <strong>{sig.snapshot_count}</strong>
                              </div>
                              <div
                                className={
                                  sig.total_pasted_chars > 0 &&
                                  !summary.telemetrySummary.selfCopyVerifiedClean
                                    ? 'text-danger fw-semibold'
                                    : 'text-muted'
                                }
                              >
                                Paste:{' '}
                                {sig.total_pasted_chars > 0
                                  ? `بیشینه ${sig.max_single_paste_chars} / کل ${sig.total_pasted_chars}`
                                  : '۰'}
                              </div>
                              {summary.telemetrySummary.prePassNovelJump > 0 && (
                                <div
                                  className={
                                    summary.telemetrySummary.prePassNovelJump >= 160
                                      ? 'text-warning-emphasis fw-semibold'
                                      : 'text-muted'
                                  }
                                >
                                  جهش واقعی سرور: +{summary.telemetrySummary.prePassNovelJump}{' '}
                                  کاراکتر
                                </div>
                              )}
                              {summary.telemetrySummary.postPassPaste > 0 && (
                                <div className="text-muted">
                                  پس از قبولی: {summary.telemetrySummary.postPassPaste} Paste
                                </div>
                              )}
                              <div className="text-muted">
                                ترمینال: {sig.terminal_runs} · زمان: {formatDuration(activeSecs)}
                              </div>
                              {sig.unexplained_chars > 0 && (
                                <div className="mt-1">
                                  <Badge
                                    bg="warning"
                                    text="dark"
                                    title="رشد کد در اسنپ‌شات سمت سرور بدون تطابق با تایپ یا Paste کلاینت"
                                  >
                                    رشد بدون توضیح: +{sig.unexplained_chars}
                                  </Badge>
                                </div>
                              )}
                              {sig.terminal_suspicious_cmds > 0 && (
                                <div className="mt-1">
                                  <Badge
                                    bg="danger"
                                    title="اجرای دستورات شبکه/دانلود یا base64 در ترمینال"
                                  >
                                    <i className="bi bi-terminal-x me-1" aria-hidden="true" />
                                    {sig.terminal_suspicious_cmds} دستور مشکوک
                                  </Badge>
                                </div>
                              )}
                            </td>
                            <td style={{ minWidth: '320px' }}>
                              <div className="d-flex flex-column gap-2">
                                <div className="d-flex flex-wrap align-items-start gap-2">
                                  {roleSummary && (
                                    <span
                                      className={`sh-int-chip ${
                                        roleSummary.badgeTone === 'copier'
                                          ? 'sh-int-chip-copier'
                                          : roleSummary.badgeTone === 'source'
                                            ? 'sh-int-chip-source'
                                            : roleSummary.badgeTone === 'danger'
                                              ? 'sh-int-chip-danger'
                                              : 'sh-int-chip-warning'
                                      }`}
                                      title={roleSummary.scoreImpactFa}
                                    >
                                      <i
                                        className={`bi ${
                                          roleSummary.role === 'probable_copier'
                                            ? 'bi-arrow-down-left-circle-fill'
                                            : roleSummary.role === 'probable_source'
                                              ? 'bi-pen-fill'
                                              : 'bi-exclamation-diamond-fill'
                                        }`}
                                        aria-hidden="true"
                                      />
                                      {roleSummary.badgeLabelFa}
                                      {roleSummary.timeDeltaLabelFa
                                        ? ` (${roleSummary.timeDeltaLabelFa})`
                                        : ''}
                                    </span>
                                  )}
                                  <div className="sh-int-headline">{summary.headlineFa}</div>
                                </div>

                                <div className="d-flex flex-wrap gap-1 align-items-center">
                                  {sig.foreign_watermark_uids.length > 0 && (
                                    <span className="sh-int-chip sh-int-chip-danger">
                                      <i className="bi bi-fingerprint" aria-hidden="true" />
                                      واترمارک فایل:{' '}
                                      {blindMode
                                        ? `${sig.foreign_watermark_uids.length} شناسه خارجی`
                                        : sig.foreign_watermark_uids.join(', ')}
                                    </span>
                                  )}
                                  {sig.cross_term_match_json && (
                                    <span
                                      className={`sh-int-chip ${
                                        sig.cross_term_match_json.is_self_match
                                          ? 'sh-int-chip-info'
                                          : 'sh-int-chip-danger'
                                      }`}
                                      title={
                                        blindMode
                                          ? `تطابق با ${sig.cross_term_match_json.course_instance_name} / ${sig.cross_term_match_json.assessment_tid}`
                                          : `تطابق با ${sig.cross_term_match_json.course_instance_name} / ${sig.cross_term_match_json.assessment_tid} (${sig.cross_term_match_json.uid})`
                                      }
                                    >
                                      <i className="bi bi-clock-history" aria-hidden="true" />
                                      {sig.cross_term_match_json.is_self_match
                                        ? `کد خود از ترم قبل: ${sig.cross_term_similarity}٪`
                                        : `تشابه بین‌ترمی: ${sig.cross_term_similarity}٪ (${sig.cross_term_match_json.course_instance_name})`}
                                    </span>
                                  )}
                                  {factors.length > 0 ? (
                                    factors.slice(0, 4).map((f) => (
                                      <span
                                        key={`${f.code}-${f.label}`}
                                        className={`sh-int-chip ${
                                          f.severity === 'critical' || f.severity === 'high'
                                            ? 'sh-int-chip-danger'
                                            : f.severity === 'medium'
                                              ? 'sh-int-chip-warning'
                                              : f.severity === 'mitigating'
                                                ? 'sh-int-chip-success'
                                                : 'sh-int-chip-neutral'
                                        }`}
                                      >
                                        {f.label}{' '}
                                        <span className="text-nowrap" dir="ltr">
                                          ({f.delta > 0 ? `+${f.delta}` : f.delta})
                                        </span>
                                      </span>
                                    ))
                                  ) : sig.reasons_json.length === 0 ? (
                                    <span className="text-muted small">بدون هشدار</span>
                                  ) : (
                                    sig.reasons_json.slice(0, 3).map((r) => (
                                      <span key={r} className="sh-int-chip sh-int-chip-neutral">
                                        {r}
                                      </span>
                                    ))
                                  )}
                                </div>

                                <div className="d-flex flex-wrap gap-1 align-items-center">
                                  {summary.topPeer && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline-danger"
                                      className="py-0 px-2"
                                      style={{ fontSize: '0.73rem' }}
                                      onClick={() => void openPairDiff(summary.topPeer!.pairId)}
                                    >
                                      <i className="bi bi-people me-1" aria-hidden="true" />
                                      مقایسه {summary.topPeer.astSimilarity}٪ با{' '}
                                      {summary.topPeer.peerName}
                                      {roleSummary?.timeDeltaLabelFa
                                        ? ` · ${roleSummary.timeDeltaLabelFa}`
                                        : ''}
                                    </Button>
                                  )}
                                  {nextAction && nextAction.code !== 'none' && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={
                                        nextAction.variant === 'danger'
                                          ? 'danger'
                                          : nextAction.variant === 'warning'
                                            ? 'warning'
                                            : nextAction.variant === 'info'
                                              ? 'info'
                                              : nextAction.variant === 'success'
                                                ? 'success'
                                                : 'secondary'
                                      }
                                      className={`py-0 px-2 fw-semibold ${
                                        nextAction.variant === 'warning' ||
                                        nextAction.variant === 'info'
                                          ? 'text-dark'
                                          : ''
                                      }`}
                                      style={{ fontSize: '0.74rem' }}
                                      onClick={() => {
                                        if (nextAction.code === 'pair_diff' && summary.topPeer) {
                                          void openPairDiff(summary.topPeer.pairId);
                                        } else if (
                                          (nextAction.code === 'replay' ||
                                            nextAction.code.includes('paste')) &&
                                          sig.workspace_id
                                        ) {
                                          void openWorkspaceReplay(
                                            sig.workspace_id,
                                            `${formatStudentName(sig.user_id, sig.user_name, sig.uid)} — ${sig.qid}`,
                                            sig,
                                          );
                                        } else if (
                                          nextAction.code === 'ref_diff' &&
                                          sig.submission_id &&
                                          hasRef
                                        ) {
                                          void openReferenceDiff(sig.submission_id);
                                        } else if (
                                          nextAction.code === 'oral_defense' &&
                                          sig.submission_id
                                        ) {
                                          void openOralDefense(sig.submission_id, sig.user_id);
                                        } else if (
                                          nextAction.code === 'kudos' &&
                                          canEdit &&
                                          sig.submission_id
                                        ) {
                                          openKudosModal({
                                            submissionId: sig.submission_id,
                                            studentName: formatStudentName(
                                              sig.user_id,
                                              sig.user_name,
                                              sig.uid,
                                            ),
                                            qid: sig.qid,
                                          });
                                        } else {
                                          openSignalReview(sig);
                                        }
                                      }}
                                    >
                                      پیشنهاد: {nextAction.label}
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td style={{ minWidth: '175px' }}>
                              <div className="d-flex flex-wrap gap-1">
                                <Button
                                  size="sm"
                                  variant={sig.risk_score >= 35 ? 'primary' : 'outline-primary'}
                                  onClick={() => openSignalReview(sig)}
                                >
                                  <i className="bi bi-clipboard2-check me-1" aria-hidden="true" />
                                  {canEdit ? 'پرونده و تصمیم' : 'جزئیات پرونده'}
                                </Button>
                                {sig.workspace_id && (
                                  <Button
                                    size="sm"
                                    variant="outline-secondary"
                                    onClick={() =>
                                      void openWorkspaceReplay(
                                        sig.workspace_id!,
                                        `${formatStudentName(sig.user_id, sig.user_name, sig.uid)} — ${sig.qid}`,
                                        sig,
                                      )
                                    }
                                  >
                                    <i className="bi bi-play-circle me-1" aria-hidden="true" />
                                    بازپخش
                                  </Button>
                                )}
                                {summary.topPeer && (
                                  <Button
                                    size="sm"
                                    variant="outline-danger"
                                    onClick={() => void openPairDiff(summary.topPeer!.pairId)}
                                  >
                                    <i className="bi bi-people me-1" aria-hidden="true" />
                                    مقایسه با هم‌کلاسی
                                  </Button>
                                )}
                                {sig.submission_id && hasRef && (
                                  <Button
                                    size="sm"
                                    variant={
                                      sig.solution_similarity >= 60 ||
                                      sig.ai_canary_similarity >= 60
                                        ? 'outline-danger'
                                        : 'outline-secondary'
                                    }
                                    onClick={() => void openReferenceDiff(sig.submission_id!)}
                                  >
                                    <i className="bi bi-file-diff me-1" aria-hidden="true" />
                                    مرجع/AI
                                  </Button>
                                )}
                                {sig.submission_id && (
                                  <Button
                                    size="sm"
                                    variant="outline-secondary"
                                    onClick={() =>
                                      void openOralDefense(sig.submission_id!, sig.user_id)
                                    }
                                  >
                                    <i className="bi bi-chat-left-quote me-1" aria-hidden="true" />
                                    دفاع شفاهی
                                  </Button>
                                )}
                                {run(() => {
                                  const submissionId = sig.submission_id;
                                  if (!submissionId) return null;
                                  const kudosEntry = awardedKudosMap.get(submissionId);
                                  const targetMeta = {
                                    submissionId,
                                    studentName: formatStudentName(
                                      sig.user_id,
                                      sig.user_name,
                                      sig.uid,
                                    ),
                                    qid: sig.qid,
                                  };
                                  if (kudosEntry) {
                                    const kudosTypeLabel =
                                      kudosEntry.kudos_type === 'creative_solution'
                                        ? 'راه‌حل خلاقانه'
                                        : 'کد تمیز و خوانا';
                                    return (
                                      <span className="d-inline-flex align-items-center gap-1">
                                        <OverlayTrigger
                                          placement="top"
                                          popover={{
                                            header: kudosTypeLabel,
                                            body: (
                                              <div className="small">
                                                <div>
                                                  <strong>دلیل:</strong>{' '}
                                                  {kudosEntry.note || 'ثبت‌نشده'}
                                                </div>
                                                {kudosEntry.awarded_by_name && (
                                                  <div className="text-muted mt-1">
                                                    ثبت‌کننده: {kudosEntry.awarded_by_name}
                                                  </div>
                                                )}
                                              </div>
                                            ),
                                          }}
                                          trigger={['hover', 'focus']}
                                        >
                                          <Badge
                                            bg="success"
                                            className="py-1 px-2"
                                            style={{ cursor: 'pointer' }}
                                            onClick={() => {
                                              if (canEdit) openKudosModal(targetMeta, kudosEntry);
                                            }}
                                          >
                                            <i className="bi bi-award me-1" aria-hidden="true" />
                                            تحسین شد
                                          </Badge>
                                        </OverlayTrigger>
                                        {canEdit && (
                                          <>
                                            <Button
                                              size="sm"
                                              variant="outline-secondary"
                                              className="py-0 px-1"
                                              title="ویرایش دلیل تحسین"
                                              disabled={awardingKudosId === submissionId}
                                              onClick={() => openKudosModal(targetMeta, kudosEntry)}
                                            >
                                              <i className="bi bi-pencil" aria-hidden="true" />
                                            </Button>
                                            <Button
                                              size="sm"
                                              variant="outline-danger"
                                              className="py-0 px-1"
                                              title="لغو تحسین"
                                              disabled={awardingKudosId === submissionId}
                                              onClick={() => void handleRevokeKudos(submissionId)}
                                            >
                                              <i className="bi bi-x" aria-hidden="true" />
                                            </Button>
                                          </>
                                        )}
                                      </span>
                                    );
                                  }
                                  if (
                                    canEdit &&
                                    (sig.risk_score < 35 || sig.review_status === 'cleared')
                                  ) {
                                    return (
                                      <Button
                                        size="sm"
                                        variant="outline-success"
                                        disabled={awardingKudosId === submissionId}
                                        onClick={() => openKudosModal(targetMeta)}
                                      >
                                        <i className="bi bi-award me-1" aria-hidden="true" />
                                        تحسین
                                      </Button>
                                    );
                                  }
                                  return null;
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
            )}
          </div>
        </Tab>

        <Tab eventKey="pairs" title={`خوشه‌ها و تشابه AST (${filteredPairs.length})`}>
          {repeatPairs.length > 0 && (
            <Alert variant="warning" className="mb-3">
              <div className="fw-semibold mb-2">
                <i className="bi bi-diagram-3 me-1" aria-hidden="true" />
                هشدار تکرار شباهت در طول ترم (جفت‌هایی که در ۲ یا چند تکلیف مشابه بوده‌اند):
              </div>
              <div className="d-flex flex-wrap gap-2">
                {repeatPairs.map((rp) => (
                  <Badge
                    key={`${rp.user_id_a}-${rp.user_id_b}`}
                    bg="danger"
                    className="p-2 fw-normal"
                  >
                    {formatStudentName(rp.user_id_a, rp.name_a, rp.uid_a)} ⇄{' '}
                    {formatStudentName(rp.user_id_b, rp.name_b, rp.uid_b)} —{' '}
                    <strong>{rp.assessment_count} تکلیف</strong>
                    {rp.confirmed_count > 0
                      ? ` (${rp.confirmed_count} تأییدشده)`
                      : ''} (میانگین{' '}
                    {rp.avg_similarity}٪: {rp.assessment_tids.join(', ')})
                  </Badge>
                ))}
              </div>
            </Alert>
          )}

          <CollusionNetworkGraph
            pairs={filteredPairs}
            studentSignals={studentSignals}
            patientZeroByCluster={patientZeroByCluster}
            canaryFreeAiClusters={canaryFreeAiClusters}
            baseUrl={baseUrl}
            blindMode={blindMode}
            formatName={formatStudentName}
            onSelectPair={(pairId) => void openPairDiff(pairId)}
            onOpenTimeline={(qId, clId) => void openClusterTimeline(qId, clId)}
          />

          <div className="card mb-4">
            <div className="card-header d-flex flex-wrap justify-content-between align-items-center gap-2">
              <span className="fw-semibold">
                جفت‌های دارای تشابه ساختاری AST + تشخیص منبع احتمالی
              </span>
              <div className="d-flex flex-wrap align-items-center gap-2">
                <Form.Control
                  size="sm"
                  type="search"
                  placeholder="جستجوی دانشجو یا سوال..."
                  aria-label="جستجو در جفت‌ها"
                  style={{ width: '170px' }}
                  value={pairSearchQuery}
                  onChange={(e) => setPairSearchQuery(e.target.value)}
                />
                <Form.Select
                  size="sm"
                  aria-label="مرتب‌سازی جفت‌ها"
                  style={{ width: 'auto' }}
                  value={pairSortBy}
                  onChange={(e) =>
                    setPairSortBy(e.target.value as 'ast_desc' | 'containment_desc' | 'gap_asc')
                  }
                >
                  <option value="ast_desc">بیشترین تشابه AST</option>
                  <option value="containment_desc">بیشترین Containment</option>
                  <option value="gap_asc">کمترین فاصله زمانی</option>
                </Form.Select>
                <Form.Select
                  size="sm"
                  aria-label="فیلتر وضعیت بررسی"
                  style={{ width: 'auto' }}
                  value={reviewFilter}
                  onChange={(e) => setReviewFilter(e.target.value)}
                >
                  <option value="all">همه وضعیت‌ها</option>
                  <option value="unreviewed">بررسی‌نشده</option>
                  <option value="suspicious">مشکوک</option>
                  <option value="confirmed">تأیید تقلب</option>
                  <option value="cleared">سالم</option>
                </Form.Select>
              </div>
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>خوشه</th>
                    <th>سوال</th>
                    <th>دانشجوی اول</th>
                    <th>دانشجوی دوم</th>
                    <th>تشابه AST</th>
                    <th>Containment</th>
                    <th>سیگنال‌های تکمیلی</th>
                    <th>وضعیت بررسی</th>
                    <th>مقایسه</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPairs.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-muted py-4">
                        جفت مشابهی بالای آستانه فعلی پیدا نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredPairs.map((p) => {
                      const statusMeta = REVIEW_LABELS[p.review_status];
                      const pz =
                        p.cluster_id != null
                          ? patientZeroByCluster[`${p.question_id}:${p.cluster_id}`]
                          : undefined;
                      const sigPairA = studentSignals.find(
                        (s) => s.question_id === p.question_id && s.user_id === p.user_id_a,
                      );
                      const sigPairB = studentSignals.find(
                        (s) => s.question_id === p.question_id && s.user_id === p.user_id_b,
                      );
                      const rolePairA = sigPairA ? getSignalCollusionRole(sigPairA) : null;
                      const rolePairB = sigPairB ? getSignalCollusionRole(sigPairB) : null;
                      const isWhitelisted = whitelistedKeys.has(
                        canonicalPairKey(p.user_id_a, p.user_id_b),
                      );
                      return (
                        <tr key={p.id}>
                          <td>
                            {p.cluster_id ? <Badge bg="dark">خوشه {p.cluster_id}</Badge> : '—'}
                          </td>
                          <td>
                            <code>{p.qid}</code>
                          </td>
                          <td>
                            <div className="fw-semibold d-flex flex-wrap align-items-center gap-1">
                              <span>{formatStudentName(p.user_id_a, p.name_a, p.uid_a)}</span>
                              {rolePairA?.role === 'probable_source' &&
                              rolePairA.peer_user_id === p.user_id_b ? (
                                <span
                                  className="sh-int-chip sh-int-chip-source"
                                  title={rolePairA.reasons_fa.join(' · ')}
                                >
                                  منبع احتمالی
                                </span>
                              ) : rolePairA?.role === 'probable_copier' &&
                                rolePairA.peer_user_id === p.user_id_b ? (
                                <span
                                  className="sh-int-chip sh-int-chip-copier"
                                  title={rolePairA.reasons_fa.join(' · ')}
                                >
                                  کپی‌کننده احتمالی
                                </span>
                              ) : pz?.user_id === p.user_id_a ? (
                                <span className="sh-int-chip sh-int-chip-source" title={pz.reason}>
                                  منبع احتمالی
                                </span>
                              ) : null}
                            </div>
                            <div className="text-muted small">
                              {formatStudentUid(p.user_id_a, p.uid_a)}
                            </div>
                          </td>
                          <td>
                            <div className="fw-semibold d-flex flex-wrap align-items-center gap-1">
                              <span>{formatStudentName(p.user_id_b, p.name_b, p.uid_b)}</span>
                              {rolePairB?.role === 'probable_source' &&
                              rolePairB.peer_user_id === p.user_id_a ? (
                                <span
                                  className="sh-int-chip sh-int-chip-source"
                                  title={rolePairB.reasons_fa.join(' · ')}
                                >
                                  منبع احتمالی
                                </span>
                              ) : rolePairB?.role === 'probable_copier' &&
                                rolePairB.peer_user_id === p.user_id_a ? (
                                <span
                                  className="sh-int-chip sh-int-chip-copier"
                                  title={rolePairB.reasons_fa.join(' · ')}
                                >
                                  کپی‌کننده احتمالی
                                </span>
                              ) : pz?.user_id === p.user_id_b ? (
                                <span className="sh-int-chip sh-int-chip-source" title={pz.reason}>
                                  منبع احتمالی
                                </span>
                              ) : null}
                            </div>
                            <div className="text-muted small">
                              {formatStudentUid(p.user_id_b, p.uid_b)}
                            </div>
                          </td>
                          <td>
                            <Badge
                              bg={p.ast_similarity >= 90 ? 'danger' : 'warning'}
                              text={p.ast_similarity >= 90 ? undefined : 'dark'}
                            >
                              {p.ast_similarity}٪
                            </Badge>
                          </td>
                          <td>{p.containment}٪</td>
                          <td>
                            <div className="d-flex flex-wrap gap-1">
                              {p.shared_bug_signal && <Badge bg="danger">اشتراک خطای قبلی</Badge>}
                              {p.time_gap_seconds != null && (
                                <span
                                  className={`sh-int-chip ${
                                    p.time_gap_seconds <= 120
                                      ? 'sh-int-chip-danger'
                                      : 'sh-int-chip-neutral'
                                  }`}
                                >
                                  فاصله ارسال: {formatCollusionTimeGapFa(p.time_gap_seconds)}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="d-flex flex-wrap align-items-center gap-1">
                              <Badge bg={statusMeta.variant}>{statusMeta.label}</Badge>
                              {(isWhitelisted || p.is_suppressed) && (
                                <Badge bg="info" text="dark">
                                  همکاری مجاز / مستثنی
                                </Badge>
                              )}
                              {p.review_stale && (
                                <Badge
                                  bg="warning"
                                  text="dark"
                                  title="پس از آخرین بررسی، ارسال جدیدتری ثبت شده است"
                                >
                                  ارسال جدیدتر
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td>
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              onClick={() => void openPairDiff(p.id)}
                            >
                              <i className="bi bi-layout-split me-1" aria-hidden="true" />
                              مقایسه کد
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header fw-semibold d-flex justify-content-between align-items-center">
              <span>لیست سفید همکاری مجاز (Whitelisted Pairs — {whitelistedPairs.length})</span>
            </div>
            <div className="table-responsive">
              <table className="table table-sm align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجوی اول</th>
                    <th>دانشجوی دوم</th>
                    <th>دامنه (Scope)</th>
                    <th>دلیل ثبت</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {whitelistedPairs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted py-3 small">
                        هنوز جفتی در لیست سفید ثبت نشده است. از پنجره مقایسه کد می‌توانید جفت‌ها را به
                        لیست سفید اضافه کنید.
                      </td>
                    </tr>
                  ) : (
                    whitelistedPairs.map((w) => (
                      <tr key={w.id}>
                        <td className="small fw-semibold">
                          {formatStudentName(w.user_id_a, w.name_a, w.uid_a)} (
                          {formatStudentUid(w.user_id_a, w.uid_a)})
                        </td>
                        <td className="small fw-semibold">
                          {formatStudentName(w.user_id_b, w.name_b, w.uid_b)} (
                          {formatStudentUid(w.user_id_b, w.uid_b)})
                        </td>
                        <td>
                          <Badge
                            bg={w.scope === 'course_instance' ? 'primary' : 'info'}
                            text={w.scope === 'course_instance' ? undefined : 'dark'}
                          >
                            {w.scope === 'course_instance' ? 'کل ترم' : 'همین تکلیف'}
                          </Badge>
                        </td>
                        <td className="small text-muted">{w.reason}</td>
                        <td>
                          {canEdit && (
                            <Button
                              size="sm"
                              variant="outline-danger"
                              disabled={whitelistSaving}
                              onClick={() => void toggleWhitelistPair(w.user_id_a, w.user_id_b)}
                            >
                              حذف از لیست سفید
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Tab>

        <Tab eventKey="heatmap" title={`نقشه خطاهای کلاس (${errorHeatmap.length})`}>
          <div className="card mb-4">
            <div className="card-header fw-semibold">
              تحلیل گلوگاه‌های آموزشی و پرتکرارترین خطاهای دانشجویان
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>سوال</th>
                    <th>تعداد دانشجو</th>
                    <th>نرخ حل موفق</th>
                    <th>میانگین تلاش</th>
                    <th>میانه زمان حل</th>
                    <th>پرتکرارترین خطاهای کلاس</th>
                  </tr>
                </thead>
                <tbody>
                  {errorHeatmap.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center text-muted py-4">
                        هنوز ارسالی برای این تکلیف ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    errorHeatmap.map((row) => {
                      const passPct =
                        row.total_students > 0
                          ? Math.round((row.passed_students / row.total_students) * 100)
                          : 0;
                      return (
                        <tr key={row.question_id}>
                          <td>
                            <div className="fw-semibold">{row.question_title ?? row.qid}</div>
                            <code className="small">{row.qid}</code>
                          </td>
                          <td>{row.total_students}</td>
                          <td style={{ minWidth: '140px' }}>
                            <div className="d-flex align-items-center gap-2">
                              <div className="progress flex-grow-1" style={{ height: '8px' }}>
                                <div
                                  className="progress-bar bg-success"
                                  style={{ width: `${passPct}%` }}
                                />
                              </div>
                              <span className="small fw-semibold">{passPct}٪</span>
                            </div>
                          </td>
                          <td>{row.avg_attempts}</td>
                          <td className="small">{formatDuration(row.median_duration_sec)}</td>
                          <td>
                            <div className="d-flex flex-wrap gap-1">
                              {row.top_errors.length === 0 ? (
                                <span className="text-muted small">بدون خطای پرتکرار</span>
                              ) : (
                                row.top_errors.slice(0, 4).map((err) => (
                                  <Badge key={err.kind} bg="danger" className="bg-opacity-75">
                                    {err.kind}: {err.count}
                                    {err.affected_students != null
                                      ? ` (${err.affected_students} نفر)`
                                      : ''}
                                  </Badge>
                                ))
                              )}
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

          {testCaseBreakdown.length > 0 && (
            <div className="card mb-4">
              <div className="card-header fw-semibold">
                آمار شکست به تفکیک هر تست‌کیس (Per-Test-Case Diagnostic)
              </div>
              <div className="table-responsive">
                <table className="table table-sm table-hover align-middle mb-0">
                  <thead>
                    <tr>
                      <th>سوال</th>
                      <th>نام تست‌کیس</th>
                      <th>کل اجراها</th>
                      <th>تعداد شکست</th>
                      <th>دانشجویان درگیر</th>
                      <th>نرخ شکست</th>
                    </tr>
                  </thead>
                  <tbody>
                    {testCaseBreakdown
                      .filter((t) => questionFilter === 'all' || t.question_id === questionFilter)
                      .map((t) => {
                        const failPct =
                          t.total_runs > 0 ? Math.round((t.fail_count / t.total_runs) * 100) : 0;
                        return (
                          <tr key={`${t.question_id}-${t.test_name}`}>
                            <td>
                              <code>{t.qid}</code>
                            </td>
                            <td>{t.test_name}</td>
                            <td>{t.total_runs}</td>
                            <td>{t.fail_count}</td>
                            <td>{t.distinct_failing_students} نفر</td>
                            <td style={{ minWidth: '150px' }}>
                              <div className="d-flex align-items-center gap-2">
                                <div className="progress flex-grow-1" style={{ height: '8px' }}>
                                  <div
                                    className={`progress-bar ${failPct >= 60 ? 'bg-danger' : failPct >= 30 ? 'bg-warning' : 'bg-info'}`}
                                    style={{ width: `${failPct}%` }}
                                  />
                                </div>
                                <span className="small fw-semibold">{failPct}٪</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {Object.keys(strategiesByQuestion).length > 0 && (
            <div className="card mb-4">
              <div className="card-header fw-semibold">
                توزیع راهبردهای حل موفق دانشجویان (Solution Strategy Clusters)
              </div>
              <div className="card-body">
                <div className="row g-3">
                  {Object.entries(strategiesByQuestion)
                    .filter(([qId]) => questionFilter === 'all' || qId === questionFilter)
                    .map(([qId, clusters]) => {
                      const qLabel =
                        uniqueQuestions.find(([id]) => id === qId)?.[1] ?? `Question #${qId}`;
                      return (
                        <div key={qId} className="col-md-6">
                          <div className="border rounded p-2 h-100">
                            <div className="fw-semibold small mb-2">
                              <code>{qLabel}</code>
                            </div>
                            <div className="d-flex flex-column gap-2">
                              {clusters.map((c) => (
                                <div key={c.label}>
                                  <div className="d-flex justify-content-between small mb-1">
                                    <span>{c.label}</span>
                                    <span className="text-muted">
                                      {c.count} نفر ({c.pct}٪)
                                    </span>
                                  </div>
                                  <div className="progress" style={{ height: '6px' }}>
                                    <div
                                      className="progress-bar bg-primary"
                                      style={{ width: `${c.pct}%` }}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header fw-semibold">تبِ شب ددلاین (توزیع ساعتی ارسال‌های تکلیف)</div>
            <div className="card-body">
              <SubmissionHourChart rows={hourTimeline} />
            </div>
          </div>
        </Tab>

        <Tab eventKey="struggling" title={`رادار دانشجویان گیرکرده (${strugglingStudents.length})`}>
          <div className="card">
            <div className="card-header fw-semibold">
              دانشجویان نیازمند کمک فوری (۴ تلاش یا بیشتر و هنوز بدون نمره کامل)
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجو</th>
                    <th>سوال</th>
                    <th>تعداد تلاش</th>
                    <th>بهترین نمره</th>
                    <th>زمان سپری‌شده</th>
                    <th>بررسی روند کد</th>
                  </tr>
                </thead>
                <tbody>
                  {strugglingStudents.filter(
                    (s) => questionFilter === 'all' || s.question_id === questionFilter,
                  ).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center text-muted py-4">
                        در حال حاضر دانشجوی گیرکرده‌ای مطابق فیلتر فعلی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    strugglingStudents
                      .filter((s) => questionFilter === 'all' || s.question_id === questionFilter)
                      .map((s) => (
                        <tr key={`${s.user_id}-${s.question_id}`}>
                          <td>
                            <div className="fw-semibold">
                              {formatStudentName(s.user_id, s.user_name, s.uid)}
                            </div>
                            <div className="text-muted small">
                              {formatStudentUid(s.user_id, s.uid)}
                            </div>
                          </td>
                          <td>
                            <code>{s.qid}</code>
                          </td>
                          <td>
                            <Badge
                              bg={s.number_attempts >= 8 ? 'danger' : 'warning'}
                              text={s.number_attempts >= 8 ? undefined : 'dark'}
                            >
                              {s.number_attempts} تلاش
                            </Badge>
                          </td>
                          <td>{Math.round(s.highest_score * 100)}٪</td>
                          <td className="small">{formatDuration(s.duration_sec)}</td>
                          <td>
                            {s.workspace_id ? (
                              <Button
                                size="sm"
                                variant="outline-primary"
                                onClick={() =>
                                  void openWorkspaceReplay(
                                    s.workspace_id!,
                                    `${formatStudentName(s.user_id, s.user_name, s.uid)} — ${s.qid}`,
                                    null,
                                    {
                                      userId: s.user_id,
                                      userName: s.user_name,
                                      uid: s.uid,
                                      qid: s.qid,
                                    },
                                  )
                                }
                              >
                                <i className="bi bi-play-circle me-1" aria-hidden="true" />
                                بازپخش کد
                              </Button>
                            ) : (
                              <span className="text-muted small">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Tab>

        <Tab eventKey="watermark" title="ردیاب واترمارک نامرئی">
          <div className="card">
            <div className="card-header fw-semibold">
              رمزگشایی واترمارک نامرئی از متن سوال لو رفته (Zero-Width Watermark Decoder)
            </div>
            <div className="card-body">
              <p className="text-muted small">
                اگر متن سوالی در کانال‌ها، گروه‌ها یا سایت‌های پرسش و پاسخ منتشر شده است، آن را عیناً
                اینجا Paste کنید تا شناسه دانشجوی منبع (در صورت وجود واترمارک نامرئی) استخراج شود.
              </p>
              <Form.Control
                as="textarea"
                rows={4}
                className="mb-2"
                placeholder="متن کپی‌شده از سوال را اینجا قرار دهید..."
                value={watermarkText}
                onChange={(e) => setWatermarkText(e.target.value)}
              />
              <Button
                size="sm"
                variant="primary"
                disabled={watermarkLoading || !watermarkText.trim()}
                onClick={() => void handleDecodeWatermark()}
              >
                <i className="bi bi-search me-1" aria-hidden="true" />
                {watermarkLoading ? 'در حال بررسی...' : 'بررسی واترمارک'}
              </Button>

              {watermarkError && (
                <Alert variant="danger" className="mt-3 mb-0">
                  {watermarkError}
                </Alert>
              )}
              {watermarkUsers !== null && (
                <div className="mt-3">
                  {watermarkUsers.length === 0 ? (
                    <Alert variant="secondary" className="mb-0">
                      هیچ واترمارک کاربری در این متن شناسایی نشد.
                    </Alert>
                  ) : (
                    <Alert variant="warning" className="mb-0">
                      <div className="fw-semibold mb-1">کاربر(ان) شناسایی‌شده از واترمارک متن:</div>
                      <div className="d-flex flex-wrap gap-2">
                        {watermarkUsers.map((u) => (
                          <Badge key={u.id} bg="danger" className="p-2">
                            {u.name ?? u.uid} ({u.uid}) — شناسه #{u.id}
                          </Badge>
                        ))}
                      </div>
                    </Alert>
                  )}
                </div>
              )}
            </div>
          </div>
        </Tab>
      </Tabs>

      {/* Side-by-Side Diff & Review Modal */}
      <Modal
        show={diffLoading || diffData !== null || diffError !== null}
        size="xl"
        onHide={() => {
          setDiffData(null);
          setDiffError(null);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5 d-flex align-items-center gap-2 flex-wrap">
            <span>
              مقایسه دوطرفه کد (AST Diff)
              {diffData && ` — ${diffData.qid} (${diffData.ast_similarity}٪ تشابه)`}
            </span>
            {diffData && (
              <>
                <a
                  href={`${baseUrl}/pair/${diffData.id}/report${blindMode ? '?blind=1' : ''}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-sm btn-outline-secondary"
                >
                  <i className="bi bi-printer me-1" aria-hidden="true" />
                  چاپ پرونده مستند (PDF)
                </a>
                <Form.Check
                  type="switch"
                  id="diff-sync-scroll"
                  label="اسکرول هم‌زمان"
                  className="small mb-0 ms-2"
                  checked={syncScroll}
                  onChange={(e) => setSyncScroll(e.target.checked)}
                />
              </>
            )}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {diffError && <Alert variant="danger">{diffError}</Alert>}
          {diffLoading && <div className="text-center py-4">در حال بارگذاری کدها...</div>}
          {diffData && (
            <>
              {diffData.review_stale && (
                <Alert variant="warning" className="py-2 small">
                  <i className="bi bi-exclamation-triangle me-1" aria-hidden="true" />
                  وضعیت بررسی فعلی از تحلیل قبلی منتقل شده است، اما یکی از دو دانشجو پس از آن ارسال
                  جدیدتری ثبت کرده است؛ لطفاً کدها را بازبینی و مجدداً ذخیره کنید.
                </Alert>
              )}
              {run(() => {
                const sigA = studentSignals.find(
                  (s) => s.qid === diffData.qid && s.user_id === diffData.user_id_a,
                );
                const sigB = studentSignals.find(
                  (s) => s.qid === diffData.qid && s.user_id === diffData.user_id_b,
                );
                if (!sigA && !sigB) return null;
                const tsA = Date.parse(diffData.submitted_at_a);
                const tsB = Date.parse(diffData.submitted_at_b);
                const gapSec =
                  Number.isFinite(tsA) && Number.isFinite(tsB)
                    ? Math.round(Math.abs(tsA - tsB) / 1000)
                    : null;
                const renderSideCard = (
                  name: string,
                  sig: StudentSignalRow | undefined,
                  submittedAt: string,
                  isEarlier: boolean | null,
                ) => {
                  const summarySide = sig ? buildRowSummary(sig) : null;
                  const roleSide = summarySide?.collusionRoleSummary;
                  return (
                    <div className="col-md-6">
                      <div
                        className={`sh-int-role-card h-100 ${
                          roleSide?.role === 'probable_copier'
                            ? 'is-copier'
                            : roleSide?.role === 'probable_source'
                              ? 'is-source'
                              : ''
                        }`}
                      >
                        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1">
                          <span className="fw-bold small">{name}</span>
                          <div className="d-flex flex-wrap align-items-center gap-1">
                            {roleSide && (
                              <span
                                className={`sh-int-chip ${
                                  roleSide.badgeTone === 'copier'
                                    ? 'sh-int-chip-copier'
                                    : roleSide.badgeTone === 'source'
                                      ? 'sh-int-chip-source'
                                      : 'sh-int-chip-danger'
                                }`}
                              >
                                {roleSide.badgeLabelFa}
                              </span>
                            )}
                            {sig && <RiskBadge score={sig.risk_score} />}
                          </div>
                        </div>
                        <div className="small text-body-secondary">
                          زمان ارسال: {new Date(submittedAt).toLocaleString('fa-IR')}
                          {isEarlier !== null && gapSec != null && gapSec >= 60 && (
                            <span className="ms-1 fw-semibold">
                              ({formatCollusionTimeGapFa(gapSec)} {isEarlier ? 'زودتر' : 'دیرتر'})
                            </span>
                          )}
                        </div>
                        {sig && summarySide && (
                          <div className="small text-muted mt-1">
                            تایپ: <strong>{sig.total_typed_chars}</strong> · Paste:{' '}
                            <strong>{sig.total_pasted_chars}</strong> · اسنپ‌شات:{' '}
                            <strong>{sig.snapshot_count}</strong> · ترمینال:{' '}
                            <strong>{sig.terminal_runs}</strong> · جهش سرور:{' '}
                            <strong>+{summarySide.telemetrySummary.prePassNovelJump}</strong>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                };
                const aEarlier = Number.isFinite(tsA) && Number.isFinite(tsB) ? tsA <= tsB : null;
                return (
                  <div className="row g-2 mb-3">
                    {renderSideCard(
                      formatStudentName(diffData.user_id_a, diffData.name_a, diffData.uid_a),
                      sigA,
                      diffData.submitted_at_a,
                      aEarlier,
                    )}
                    {renderSideCard(
                      formatStudentName(diffData.user_id_b, diffData.name_b, diffData.uid_b),
                      sigB,
                      diffData.submitted_at_b,
                      aEarlier === null ? null : !aEarlier,
                    )}
                  </div>
                );
              })}
              {diffData.matched_lines.rename_evidence && (
                <RenameEvidenceCard
                  evidence={diffData.matched_lines.rename_evidence}
                  directionLabel={`${formatStudentName(diffData.user_id_a, diffData.name_a, diffData.uid_a)} ↔ ${formatStudentName(diffData.user_id_b, diffData.name_b, diffData.uid_b)}`}
                />
              )}
              <div className="d-flex flex-wrap gap-3 small text-muted mb-2">
                <span>
                  <span
                    className="d-inline-block rounded me-1"
                    style={{
                      width: '12px',
                      height: '12px',
                      backgroundColor: 'rgba(255, 193, 7, 0.45)',
                    }}
                  />
                  خطوط مشابه AST
                </span>
                <span>
                  <span
                    className="d-inline-block rounded me-1"
                    style={{
                      width: '12px',
                      height: '12px',
                      backgroundColor: 'rgba(13, 110, 253, 0.28)',
                    }}
                  />
                  خطوط یکتای هر دانشجو
                </span>
                <span>
                  <span
                    className="d-inline-block rounded me-1"
                    style={{
                      width: '12px',
                      height: '12px',
                      backgroundColor: 'rgba(108, 117, 125, 0.25)',
                    }}
                  />
                  سطر متنی مشترک/زمینه
                </span>
              </div>
              <div className="row g-3 mb-3">
                {run(() => {
                  const listA =
                    diffData.files_a && diffData.files_a.length > 0
                      ? diffData.files_a
                      : [{ name: diffData.file_name_a, code: diffData.code_a }];
                  const listB =
                    diffData.files_b && diffData.files_b.length > 0
                      ? diffData.files_b
                      : [{ name: diffData.file_name_b, code: diffData.code_b }];
                  const fileA = listA[Math.min(diffFileIdxA, listA.length - 1)];
                  const fileB = listB[Math.min(diffFileIdxB, listB.length - 1)];
                  const byFileA = diffData.matched_lines.by_file?.a;
                  const byFileB = diffData.matched_lines.by_file?.b;
                  const linesA =
                    byFileA && Object.hasOwn(byFileA, fileA.name)
                      ? byFileA[fileA.name]
                      : diffData.matched_lines.a;
                  const linesB =
                    byFileB && Object.hasOwn(byFileB, fileB.name)
                      ? byFileB[fileB.name]
                      : diffData.matched_lines.b;
                  return (
                    <>
                      <div className="col-md-6">
                        <div className="fw-semibold mb-1">
                          {formatStudentName(diffData.user_id_a, diffData.name_a, diffData.uid_a)} (
                          {formatStudentUid(diffData.user_id_a, diffData.uid_a)})
                        </div>
                        <div className="d-flex align-items-center justify-content-between gap-2 text-muted small mb-2">
                          <span>
                            فایل: <code>{fileA.name}</code> — ارسال:{' '}
                            {new Date(diffData.submitted_at_a).toLocaleString('fa-IR')}
                          </span>
                          {listA.length > 1 && (
                            <Form.Select
                              size="sm"
                              aria-label="فایل دانشجوی اول"
                              style={{ width: 'auto' }}
                              value={diffFileIdxA}
                              onChange={(e) => setDiffFileIdxA(Number(e.target.value))}
                            >
                              {listA.map((f, idx) => (
                                <option key={f.name} value={idx}>
                                  {f.name}
                                </option>
                              ))}
                            </Form.Select>
                          )}
                        </div>
                        <CodeLinesView
                          code={fileA.code}
                          highlightedLines={linesA}
                          otherCode={fileB.code}
                          scrollRef={diffScrollARef}
                          onScroll={() => handleSyncedDiffScroll('a')}
                        />
                      </div>
                      <div className="col-md-6">
                        <div className="fw-semibold mb-1">
                          {formatStudentName(diffData.user_id_b, diffData.name_b, diffData.uid_b)} (
                          {formatStudentUid(diffData.user_id_b, diffData.uid_b)})
                        </div>
                        <div className="d-flex align-items-center justify-content-between gap-2 text-muted small mb-2">
                          <span>
                            فایل: <code>{fileB.name}</code> — ارسال:{' '}
                            {new Date(diffData.submitted_at_b).toLocaleString('fa-IR')}
                          </span>
                          {listB.length > 1 && (
                            <Form.Select
                              size="sm"
                              aria-label="فایل دانشجوی دوم"
                              style={{ width: 'auto' }}
                              value={diffFileIdxB}
                              onChange={(e) => setDiffFileIdxB(Number(e.target.value))}
                            >
                              {listB.map((f, idx) => (
                                <option key={f.name} value={idx}>
                                  {f.name}
                                </option>
                              ))}
                            </Form.Select>
                          )}
                        </div>
                        <CodeLinesView
                          code={fileB.code}
                          highlightedLines={linesB}
                          otherCode={fileA.code}
                          scrollRef={diffScrollBRef}
                          onScroll={() => handleSyncedDiffScroll('b')}
                        />
                      </div>
                    </>
                  );
                })}
              </div>

              {canEdit && (
                <div className="border-top pt-3">
                  <div className="row g-2 align-items-end mb-2">
                    <div className="col-md-3">
                      <Form.Label className="small">وضعیت بررسی استاد/TA:</Form.Label>
                      <Form.Select
                        size="sm"
                        value={reviewStatus}
                        onChange={(e) =>
                          setReviewStatus(e.target.value as SimilarityPairRow['review_status'])
                        }
                      >
                        <option value="unreviewed">بررسی‌نشده</option>
                        <option value="suspicious">مشکوک</option>
                        <option value="confirmed">تأیید تقلب</option>
                        <option value="cleared">سالم (مثبت کاذب)</option>
                      </Form.Select>
                    </div>
                    <div className="col-md-7">
                      <Form.Label className="small">یادداشت محرمانه کادر آموزشی:</Form.Label>
                      <Form.Control
                        size="sm"
                        type="text"
                        placeholder="مثلاً: در مصاحبه شفاهی توضیح داد..."
                        value={reviewerNotes}
                        onChange={(e) => setReviewerNotes(e.target.value)}
                      />
                    </div>
                    <div className="col-md-2">
                      <Button
                        size="sm"
                        variant="primary"
                        className="w-100"
                        disabled={savingReview}
                        onClick={() => void savePairReview()}
                      >
                        {savingReview ? 'در حال ثبت...' : 'ذخیره بررسی'}
                      </Button>
                    </div>
                  </div>
                  <div className="row g-2 align-items-end pt-2 border-top">
                    <div className="col-md-5">
                      <Form.Label className="small">دلیل همکاری مجاز (Whitelist):</Form.Label>
                      <Form.Control
                        size="sm"
                        type="text"
                        placeholder="مثلاً: هم‌تیمی رسمی پروژه یا خواهر/برادر"
                        value={whitelistReason}
                        onChange={(e) => setWhitelistReason(e.target.value)}
                      />
                    </div>
                    <div className="col-md-4">
                      <Form.Label className="small">دامنه معافیت:</Form.Label>
                      <Form.Select
                        size="sm"
                        value={whitelistScope}
                        onChange={(e) =>
                          setWhitelistScope(e.target.value as 'assessment' | 'course_instance')
                        }
                      >
                        <option value="assessment">فقط همین تکلیف</option>
                        <option value="course_instance">کل ترم</option>
                      </Form.Select>
                    </div>
                    <div className="col-md-3">
                      {run(() => {
                        const isWl = whitelistedKeys.has(
                          canonicalPairKey(diffData.user_id_a, diffData.user_id_b),
                        );
                        return (
                          <Button
                            size="sm"
                            variant={isWl ? 'outline-danger' : 'outline-info'}
                            className="w-100"
                            disabled={whitelistSaving}
                            onClick={() =>
                              void toggleWhitelistPair(
                                diffData.user_id_a,
                                diffData.user_id_b,
                                whitelistReason,
                                whitelistScope,
                              )
                            }
                          >
                            {isWl ? 'حذف از لیست سفید' : 'افزودن به لیست سفید'}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </Modal.Body>
      </Modal>

      {/* Code Replay Studio Modal */}
      <Modal
        show={replayLoading || replayData !== null || replayError !== null}
        size="xl"
        onHide={() => {
          setReplayData(null);
          setReplayError(null);
          setIsPlaying(false);
          setReplaySessionIdx(null);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5 d-flex flex-wrap align-items-center gap-2">
            <span>
              بازپخش روند نوشتن کد —{' '}
              {replayUser
                ? `${formatStudentName(replayUser.userId, replayUser.userName, replayUser.uid)} — ${replayUser.qid}`
                : replayTitle}
            </span>
            {replaySignal && (
              <>
                <RiskBadge score={replaySignal.risk_score} />
                <Badge bg={SIGNAL_REVIEW_LABELS[replaySignal.review_status].bg}>
                  {SIGNAL_REVIEW_LABELS[replaySignal.review_status].label}
                </Badge>
              </>
            )}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {replayError && <Alert variant="danger">{replayError}</Alert>}
          {replayLoading && <div className="text-center py-4">در حال بارگذاری تاریخچه کد...</div>}

          {replayData?.process_summary && replayData.process_summary.story_lines_fa.length > 0 && (
            <div className="border rounded p-2 mb-2 bg-body-tertiary">
              <div className="small fw-semibold mb-1">
                <i className="bi bi-journal-text me-1 text-primary" aria-hidden="true" />
                روایت خودکار فرآیند حل:
              </div>
              <div className="d-flex flex-column gap-1 small text-body-secondary">
                {replayData.process_summary.story_lines_fa.map((line) => (
                  <div key={line}>• {line}</div>
                ))}
              </div>
              {replayData.foreign_identifier_hints &&
                replayData.foreign_identifier_hints.length > 0 && (
                  <div className="d-flex flex-wrap gap-1 mt-2 pt-2 border-top">
                    {replayData.foreign_identifier_hints.map((h) => (
                      <Badge key={`${h.kind}-${h.identifier}`} bg="danger">
                        هشدار متغیر غریبه: {h.detail_fa}
                      </Badge>
                    ))}
                  </div>
                )}
            </div>
          )}

          {replaySignal && (
            <div className="border rounded p-2 mb-3 bg-body-tertiary">
              <div className="fw-semibold small mb-2">
                تفکیک ۴محوره اصالت فرآیند حل (Process Authenticity Breakdown)
              </div>
              <div className="row g-2">
                {getSignalAxes(replaySignal).map((axis) => (
                  <div key={axis.key} className="col-6 col-md-3" title={axis.details.join(' | ')}>
                    <div className="d-flex justify-content-between small mb-1">
                      <span>{axis.label}</span>
                      <span className="fw-semibold">
                        {axis.score != null ? `${axis.score}٪` : 'ناموجود'}
                      </span>
                    </div>
                    <div className="progress" style={{ height: '6px' }}>
                      <div
                        role="progressbar"
                        aria-label={axis.label}
                        aria-valuenow={axis.score ?? 0}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className={`progress-bar ${
                          axis.status === 'good'
                            ? 'bg-success'
                            : axis.status === 'warn'
                              ? 'bg-warning'
                              : axis.status === 'bad'
                                ? 'bg-danger'
                                : 'bg-secondary bg-opacity-25'
                        }`}
                        style={{ width: `${axis.score ?? 100}%` }}
                      />
                    </div>
                    {axis.details.length > 0 && (
                      <div className="text-muted" style={{ fontSize: '0.7rem' }}>
                        {axis.details[0]}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {replayData && replayFileSnapshots.length === 0 && (
            <Alert variant="warning">
              هنوز اسنپ‌شاتی برای این Workspace ثبت نشده است (اسنپ‌شات‌ها روی ارسال‌ها، توقف و
              heartbeatها ذخیره می‌شوند).
            </Alert>
          )}

          {replayData && replayFileSnapshots.length > 0 && (
            <>
              {(replayData.sessions?.length ?? 0) >= 2 && (
                <div className="d-flex flex-wrap align-items-center gap-1 mb-2">
                  <span className="small text-muted me-1">جلسه‌ها:</span>
                  <Button
                    size="sm"
                    variant={replaySessionIdx === null ? 'primary' : 'outline-secondary'}
                    className="py-0 px-2"
                    onClick={() => {
                      setIsPlaying(false);
                      setReplaySessionIdx(null);
                      const allSnaps = !activeReplayFile
                        ? replayData.snapshots
                        : replayData.snapshots.filter((s) => s.file_name === activeReplayFile);
                      setReplayIndex(Math.max(0, allSnaps.length - 1));
                    }}
                  >
                    همه جلسات ({replayData.sessions!.reduce((s, x) => s + x.snapshot_count, 0)})
                  </Button>
                  {replayData.sessions!.map((sess) => {
                    const isActive = replaySessionIdx === sess.session_index;
                    return (
                      <Button
                        key={sess.session_index}
                        size="sm"
                        variant={isActive ? 'primary' : 'outline-secondary'}
                        className="py-0 px-2"
                        onClick={() => {
                          setIsPlaying(false);
                          setReplaySessionIdx(sess.session_index);
                          setReplayIndex(0);
                        }}
                      >
                        جلسه {sess.session_index} ({formatDuration(sess.duration_sec)}
                        {sess.verified_paste_count > 0
                          ? ` · ${sess.verified_paste_count} Paste`
                          : ''}
                        {sess.best_score != null ? ` · ${Math.round(sess.best_score * 100)}٪` : ''}
                        )
                      </Button>
                    );
                  })}
                </div>
              )}

              {replayFiles.length > 1 && (
                <div className="d-flex align-items-center gap-2 mb-2">
                  <Form.Label htmlFor="replay-file-select" className="mb-0 small text-muted">
                    فایل:
                  </Form.Label>
                  <Form.Select
                    id="replay-file-select"
                    size="sm"
                    style={{ width: 'auto' }}
                    value={activeReplayFile}
                    onChange={(e) => {
                      const nextFile = e.target.value;
                      setIsPlaying(false);
                      setReplayFile(nextFile);
                      setReplaySessionIdx(null);
                      const nextList = replayData.snapshots.filter((s) => s.file_name === nextFile);
                      setReplayIndex(Math.max(0, nextList.length - 1));
                    }}
                  >
                    {replayFiles.map((fn) => (
                      <option key={fn} value={fn}>
                        {fn}
                      </option>
                    ))}
                  </Form.Select>
                </div>
              )}

              {run(() => {
                const idx = Math.min(replayIndex, replayFileSnapshots.length - 1);
                const snap = replayFileSnapshots[idx];
                const prevSnap =
                  idx > 0 &&
                  replayFileSnapshots[idx - 1].workspace_version === snap.workspace_version
                    ? replayFileSnapshots[idx - 1]
                    : undefined;
                const snapIdxById = new Map(replayFileSnapshots.map((s, i) => [s.id, i]));
                const jumpIndices = replayFileSnapshots
                  .map((s, i) =>
                    (i > 0 && s.trigger_source !== 'initial' && s.char_delta >= LARGE_JUMP_CHARS) ||
                    replayVerifiedPasteSnapIds.has(s.id)
                      ? i
                      : -1,
                  )
                  .filter((i) => i >= 0);
                const submitIndices = replayFileSnapshots
                  .map((s, i) => (s.is_submit || s.trigger_source === 'submit' ? i : -1))
                  .filter((i) => i >= 0);
                const subBySnapId = new Map<string, ReplaySubmissionItem>();
                for (const s of replayData.submissions ?? []) {
                  if (s.matched_snapshot_id) subBySnapId.set(s.matched_snapshot_id, s);
                }
                const currentSub = subBySnapId.get(snap.id);

                // Unified chronological key moments for the right-hand inspector sidebar
                interface ReplayMomentItem {
                  key: string;
                  tsMs: number;
                  targetIdx: number;
                  kind: 'submit' | 'paste_verified' | 'paste_self' | 'major_delete';
                  title: string;
                  detail: string | null;
                  preview: string | null;
                  badgeText: string;
                  badgeBg: string;
                }
                const keyMoments: ReplayMomentItem[] = [];
                const minTs = new Date(replayFileSnapshots[0].created_at).getTime() - 120_000;
                const maxTs =
                  new Date(replayFileSnapshots[replayFileSnapshots.length - 1].created_at).getTime() +
                  120_000;

                for (const s of replayData.submissions ?? []) {
                  if (!s.matched_snapshot_id) continue;
                  const tIdx = snapIdxById.get(s.matched_snapshot_id);
                  if (tIdx == null) continue;
                  const pct = s.score != null ? Math.round(s.score * 100) : null;
                  keyMoments.push({
                    key: `sub-${s.id}`,
                    tsMs: new Date(s.submitted_at).getTime(),
                    targetIdx: tIdx,
                    kind: 'submit',
                    title: s.is_first_pass
                      ? '★ اولین قبولی ۱۰۰٪'
                      : pct != null
                        ? `ارسال کد (${pct}٪)`
                        : 'ارسال کد',
                    detail: s.error_summary ? s.error_summary : null,
                    preview: null,
                    badgeText: pct != null ? `${pct}٪` : 'ارسال',
                    badgeBg: s.is_first_pass || (s.score ?? 0) >= 0.9999 ? 'success' : 'warning',
                  });
                }

                for (const pv of replayData.paste_verdicts ?? []) {
                  const tsMs = new Date(pv.created_at).getTime();
                  if (tsMs < minTs || tsMs > maxTs) continue;
                  let tIdx =
                    pv.matched_snapshot_id != null
                      ? (snapIdxById.get(pv.matched_snapshot_id) ?? -1)
                      : -1;
                  if (tIdx < 0) {
                    tIdx = 0;
                    let bestD = Infinity;
                    for (let k = 0; k < replayFileSnapshots.length; k += 1) {
                      const d = Math.abs(
                        new Date(replayFileSnapshots[k].created_at).getTime() - tsMs,
                      );
                      if (d < bestD) {
                        bestD = d;
                        tIdx = k;
                      }
                    }
                  }
                  const isVerified = pv.effective_external_chars > 0;
                  keyMoments.push({
                    key: `pv-${pv.id}`,
                    tsMs,
                    targetIdx: tIdx,
                    kind: isVerified ? 'paste_verified' : 'paste_self',
                    title: isVerified
                      ? `Paste خارجی (${pv.pasted_chars} کاراکتر)`
                      : pv.status === 'self_move_or_duplicate'
                        ? `جابه‌جایی/تکرار کد خود (${pv.pasted_chars} کاراکتر)`
                        : `Paste بدون اثر روی فایل (${pv.pasted_chars} کاراکتر)`,
                    detail: isVerified
                      ? `+${pv.window_novel_chars} کاراکتر جدید تاییدشده روی سرور`
                      : 'در تطبیق اسنپ‌شات سرور کد جدید غریبه اضافه نشده (بدون جریمه)',
                    preview: pv.added_preview,
                    badgeText: isVerified ? `+${pv.window_novel_chars}` : 'کد خود',
                    badgeBg: isVerified ? 'danger' : 'secondary',
                  });
                }

                for (let k = 1; k < replayFileSnapshots.length; k += 1) {
                  const s = replayFileSnapshots[k];
                  if (s.char_delta <= -15) {
                    keyMoments.push({
                      key: `del-${s.id}`,
                      tsMs: new Date(s.created_at).getTime(),
                      targetIdx: k,
                      kind: 'major_delete',
                      title: `حذف بزرگ/بازنویسی (${s.char_delta} کاراکتر)`,
                      detail: `فریم ${k + 1}`,
                      preview: null,
                      badgeText: `${s.char_delta}`,
                      badgeBg: 'info',
                    });
                  }
                }
                keyMoments.sort((a, b) => a.tsMs - b.tsMs);

                const sigPm = replaySignal?.process_metrics_json;
                const procSummary = replayData.process_summary;
                const monoPct = procSummary
                  ? Math.round(procSummary.monotonic_ratio * 100)
                  : typeof sigPm?.append_only_ratio === 'number'
                    ? Math.round(sigPm.append_only_ratio * 100)
                    : null;
                const backtracks =
                  procSummary?.structural_backtracks ??
                  (typeof sigPm?.structural_backtracks === 'number'
                    ? sigPm.structural_backtracks
                    : null);
                const majDeletes =
                  procSummary?.major_deletes ??
                  (typeof sigPm?.major_deletes === 'number' ? sigPm.major_deletes : null);
                const pauseDens =
                  typeof sigPm?.pause_density_per_100 === 'number'
                    ? sigPm.pause_density_per_100
                    : null;
                const focusLosses =
                  typeof sigPm?.total_focus_losses === 'number' ? sigPm.total_focus_losses : null;

                return (
                  <div className="row g-3">
                    <div className="col-lg-8">
                      <ReplaySparkline
                        snapshots={replayFileSnapshots}
                        pasteEvents={replayData.telemetry}
                        pasteVerdicts={replayData.paste_verdicts}
                        submissions={replayData.submissions}
                        activeIndex={idx}
                        scaleMode={replayScaleMode}
                        onToggleScale={setReplayScaleMode}
                        onSelect={(nextIdx) => {
                          setIsPlaying(false);
                          setReplayIndex(nextIdx);
                        }}
                      />

                      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                        <div className="d-flex flex-wrap align-items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            disabled={idx <= 0}
                            title="فریم قبلی (ArrowLeft)"
                            onClick={() => {
                              setIsPlaying(false);
                              setReplayIndex((p) => Math.max(0, p - 1));
                            }}
                          >
                            <i className="bi bi-skip-backward-fill" aria-hidden="true" />
                          </Button>
                          <Button
                            size="sm"
                            variant={isPlaying ? 'warning' : 'primary'}
                            onClick={() => {
                              if (!isPlaying && idx >= replayFileSnapshots.length - 1) {
                                setReplayIndex(0);
                              }
                              setIsPlaying((p) => !p);
                            }}
                          >
                            <i
                              className={`bi ${isPlaying ? 'bi-pause-fill' : 'bi-play-fill'} me-1`}
                              aria-hidden="true"
                            />
                            {isPlaying ? 'توقف' : 'پخش'}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            disabled={idx >= replayFileSnapshots.length - 1}
                            title="فریم بعدی (ArrowRight)"
                            onClick={() => {
                              setIsPlaying(false);
                              setReplayIndex((p) => Math.min(replayFileSnapshots.length - 1, p + 1));
                            }}
                          >
                            <i className="bi bi-skip-forward-fill" aria-hidden="true" />
                          </Button>
                          <Form.Select
                            size="sm"
                            aria-label="سرعت پخش"
                            style={{ width: 'auto' }}
                            value={replaySpeedMs}
                            onChange={(e) => setReplaySpeedMs(Number(e.target.value))}
                          >
                            <option value={1800}>0.5x</option>
                            <option value={900}>1x</option>
                            <option value={450}>2x</option>
                            <option value={220}>4x</option>
                          </Form.Select>
                          <Button
                            size="sm"
                            variant={replaySmartSkip ? 'info' : 'outline-secondary'}
                            title="در هنگام پخش فقط از روی تغییرات مهم، ارسال‌ها و Pasteها بگذرد"
                            onClick={() => setReplaySmartSkip((v) => !v)}
                          >
                            پخش هوشمند
                          </Button>
                          {jumpIndices.length > 0 && (
                            <Button
                              size="sm"
                              variant="outline-danger"
                              title="میانبر: J"
                              onClick={() => {
                                setIsPlaying(false);
                                const nextJump =
                                  jumpIndices.find((j) => j > idx) ?? jumpIndices[0];
                                setReplayIndex(nextJump);
                              }}
                            >
                              جهش بعدی ({jumpIndices.length})
                            </Button>
                          )}
                          {submitIndices.length > 0 && (
                            <Button
                              size="sm"
                              variant="outline-success"
                              title="میانبر: S"
                              onClick={() => {
                                setIsPlaying(false);
                                const nextSub =
                                  submitIndices.find((j) => j > idx) ?? submitIndices[0];
                                setReplayIndex(nextSub);
                              }}
                            >
                              ارسال بعدی ({submitIndices.length})
                            </Button>
                          )}
                          <span className="small text-muted ms-1">
                            فریم {idx + 1} / {replayFileSnapshots.length}
                          </span>
                        </div>
                        <div className="d-flex flex-wrap align-items-center gap-1 small">
                          {snap.workspace_version > 1 && (
                            <Badge bg="dark">نسخه بازنشانی #{snap.workspace_version}</Badge>
                          )}
                          <Badge bg={snap.is_submit ? 'success' : 'secondary'}>
                            {snap.is_submit ? 'submit' : snap.trigger_source}
                          </Badge>
                          {currentSub && (
                            <Badge
                              bg={
                                currentSub.is_first_pass || (currentSub.score ?? 0) >= 0.9999
                                  ? 'success'
                                  : 'warning'
                              }
                              text={
                                currentSub.is_first_pass || (currentSub.score ?? 0) >= 0.9999
                                  ? undefined
                                  : 'dark'
                              }
                            >
                              {currentSub.is_first_pass ? '★ اولین قبولی ۱۰۰٪' : ''}
                              {currentSub.score != null
                                ? ` نمره ${Math.round(currentSub.score * 100)}٪`
                                : ''}
                            </Badge>
                          )}
                          <Badge
                            bg={
                              idx > 0 &&
                              snap.trigger_source !== 'initial' &&
                              snap.char_delta >= LARGE_JUMP_CHARS
                                ? 'danger'
                                : 'info'
                            }
                            text={
                              idx > 0 &&
                              snap.trigger_source !== 'initial' &&
                              snap.char_delta >= LARGE_JUMP_CHARS
                                ? undefined
                                : 'dark'
                            }
                          >
                            تغییر: {snap.char_delta >= 0 ? `+${snap.char_delta}` : snap.char_delta}{' '}
                            کاراکتر
                          </Badge>
                          <span className="text-muted">
                            {new Date(snap.created_at).toLocaleString('fa-IR')}
                          </span>
                        </div>
                      </div>

                      <div dir="ltr" className="mb-2">
                        <Form.Range
                          min={0}
                          max={Math.max(0, replayFileSnapshots.length - 1)}
                          value={idx}
                          onChange={(e) => {
                            setIsPlaying(false);
                            setReplayIndex(Number(e.target.value));
                          }}
                        />
                      </div>

                      <CodeLinesView
                        code={snap.content_text}
                        highlightedLines={[]}
                        prevCode={prevSnap?.content_text}
                      />

                      <div className="d-flex flex-wrap gap-3 small text-muted mt-2">
                        <span>
                          <strong className="text-success">+</strong> افزوده با هایلایت تغییرات
                          کاراکتری
                        </span>
                        <span>
                          <strong className="text-danger">-</strong> حذف‌شده
                        </span>
                        <span>
                          <strong style={{ color: '#a370f7' }}>↕</strong> جابه‌جایی خط (کد خود
                          دانشجو)
                        </span>
                        <span className="ms-auto">میانبر: Space پخش · J جهش · S ارسال</span>
                      </div>
                    </div>

                    <div className="col-lg-4">
                      {(monoPct != null || backtracks != null || majDeletes != null) && (
                        <div className="border rounded p-2 mb-2 bg-body-tertiary">
                          <div className="fw-semibold small mb-2">شاخص‌های فرآیند تایپ</div>
                          <div className="row g-1 small text-center">
                            {monoPct != null && (
                              <div className="col-4">
                                <div className="border rounded p-1 bg-body">
                                  <div className="text-muted" style={{ fontSize: '0.7rem' }}>
                                    خطی بودن
                                  </div>
                                  <div className="fw-bold">{monoPct}٪</div>
                                </div>
                              </div>
                            )}
                            {backtracks != null && (
                              <div className="col-4">
                                <div className="border rounded p-1 bg-body">
                                  <div className="text-muted" style={{ fontSize: '0.7rem' }}>
                                    عقب‌گرد
                                  </div>
                                  <div className="fw-bold">{backtracks}</div>
                                </div>
                              </div>
                            )}
                            {majDeletes != null && (
                              <div className="col-4">
                                <div className="border rounded p-1 bg-body">
                                  <div className="text-muted" style={{ fontSize: '0.7rem' }}>
                                    حذف بزرگ
                                  </div>
                                  <div className="fw-bold">{majDeletes}</div>
                                </div>
                              </div>
                            )}
                            {(pauseDens != null || focusLosses != null) && (
                              <div className="col-12">
                                <div className="border rounded p-1 bg-body d-flex justify-content-around">
                                  {pauseDens != null && (
                                    <span>مکث/۱۰۰ حرف: {pauseDens}</span>
                                  )}
                                  {focusLosses != null && (
                                    <span>خروج پنجره: {focusLosses}</span>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="border rounded p-2 bg-body-tertiary">
                        <div className="fw-semibold small mb-2">
                          لحظات کلیدی و بازرس Paste ({keyMoments.length})
                        </div>
                        {keyMoments.length === 0 ? (
                          <div className="small text-muted">
                            مورد غیرعادی، حذف بزرگ یا ارسال درج‌شده‌ای در این بازه ثبت نشده است.
                          </div>
                        ) : (
                          <div
                            className="d-flex flex-column gap-2 overflow-auto"
                            style={{ maxHeight: '420px' }}
                          >
                            {keyMoments.map((m) => (
                              <button
                                key={m.key}
                                type="button"
                                className={`text-start btn btn-sm border rounded p-2 ${
                                  m.kind === 'paste_verified'
                                    ? 'border-danger bg-danger bg-opacity-10'
                                    : m.targetIdx === idx
                                      ? 'border-primary bg-primary bg-opacity-10'
                                      : 'bg-body'
                                }`}
                                onClick={() => {
                                  setIsPlaying(false);
                                  setReplayIndex(m.targetIdx);
                                }}
                              >
                                <div className="d-flex justify-content-between align-items-center gap-1 mb-1">
                                  <span className="fw-semibold small text-body">{m.title}</span>
                                  <Badge
                                    bg={m.badgeBg}
                                    text={
                                      m.badgeBg === 'warning' || m.badgeBg === 'info'
                                        ? 'dark'
                                        : undefined
                                    }
                                  >
                                    {m.badgeText}
                                  </Badge>
                                </div>
                                {m.detail && (
                                  <div className="small text-body-secondary">{m.detail}</div>
                                )}
                                {m.preview && (
                                  <code
                                    dir="ltr"
                                    className="d-block mt-1 p-1 rounded bg-body-tertiary text-truncate small"
                                    style={{ maxWidth: '100%' }}
                                  >
                                    {m.preview}
                                  </code>
                                )}
                                <div
                                  className="text-muted mt-1"
                                  style={{ fontSize: '0.7rem' }}
                                >
                                  فریم {m.targetIdx + 1} ·{' '}
                                  {new Date(m.tsMs).toLocaleTimeString('fa-IR')}
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {replayData.telemetry.some((t) => t.event_type === 'internal_paste') && (
                <div className="mt-2">
                  <div className="text-muted small mb-1">
                    کپی/برش داخلی درون ویرایشگر (Internal Copy/Cut — بدون امتیاز ریسک):
                  </div>
                  <div className="d-flex flex-wrap gap-1">
                    {replayData.telemetry
                      .filter((t) => t.event_type === 'internal_paste')
                      .slice(0, 12)
                      .map((t) => (
                        <Badge key={t.id} bg="light" text="dark" className="border">
                          داخلی: {t.pasted_chars} کاراکتر —{' '}
                          {new Date(t.created_at).toLocaleTimeString('fa-IR')}
                        </Badge>
                      ))}
                  </div>
                </div>
              )}
            </>
          )}
        </Modal.Body>
        {replayData && (
          <Modal.Footer className="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <div className="d-flex flex-wrap align-items-center gap-1">
              {canEdit && replaySignal && (
                <>
                  <span className="small text-muted me-1">تصمیم سریع TA:</span>
                  <Button
                    size="sm"
                    variant={replaySignal.review_status === 'cleared' ? 'success' : 'outline-success'}
                    disabled={replayVerdictSaving}
                    onClick={() => void submitQuickSignalVerdictFromReplay('cleared')}
                  >
                    تبرئه
                  </Button>
                  <Button
                    size="sm"
                    variant={
                      replaySignal.review_status === 'oral_invited' ? 'info' : 'outline-info'
                    }
                    disabled={replayVerdictSaving}
                    onClick={() => void submitQuickSignalVerdictFromReplay('oral_invited')}
                  >
                    دعوت به دفاع
                  </Button>
                  <Button
                    size="sm"
                    variant={
                      replaySignal.review_status === 'suspicious' ? 'warning' : 'outline-warning'
                    }
                    disabled={replayVerdictSaving}
                    onClick={() => void submitQuickSignalVerdictFromReplay('suspicious')}
                  >
                    مشکوک
                  </Button>
                  <Button
                    size="sm"
                    variant={
                      replaySignal.review_status === 'confirmed' ? 'danger' : 'outline-danger'
                    }
                    disabled={replayVerdictSaving}
                    onClick={() => void submitQuickSignalVerdictFromReplay('confirmed')}
                  >
                    تأیید تخلف
                  </Button>
                </>
              )}
            </div>
            <div className="d-flex flex-wrap align-items-center gap-2">
              {replaySignal &&
                run(() => {
                  const peers =
                    pairsByQuestionUser.get(
                      `${replaySignal.question_id}:${replaySignal.user_id}`,
                    ) ?? [];
                  const topPeer = peers.at(0);
                  return (
                    <>
                      {topPeer && (
                        <Button
                          size="sm"
                          variant="outline-danger"
                          onClick={() => {
                            setReplayData(null);
                            setIsPlaying(false);
                            void openPairDiff(topPeer.pairId);
                          }}
                        >
                          مقایسه با {topPeer.peerName} ({topPeer.astSimilarity}٪)
                        </Button>
                      )}
                      {replaySignal.submission_id && (
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          onClick={() =>
                            void openOralDefense(
                              replaySignal.submission_id!,
                              replaySignal.user_id,
                            )
                          }
                        >
                          سوالات دفاع شفاهی
                        </Button>
                      )}
                    </>
                  );
                })}
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setReplayData(null);
                  setReplayError(null);
                  setIsPlaying(false);
                  setReplaySessionIdx(null);
                }}
              >
                بستن
              </Button>
            </div>
          </Modal.Footer>
        )}
      </Modal>

      {/* Oral Defense Questions Modal */}
      <Modal
        show={oralLoading || oralData !== null || oralError !== null}
        size="lg"
        onHide={() => {
          setOralData(null);
          setOralError(null);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5 d-flex align-items-center gap-2 flex-wrap">
            <span>
              سوالات پیشنهادی دفاع شفاهی (تولید خودکار از AST کد)
              {oralData &&
                ` — ${
                  oralUserId
                    ? formatStudentName(oralUserId, oralData.user_name, oralData.uid)
                    : (oralData.user_name ?? oralData.uid)
                } (${oralData.qid})`}
            </span>
            {oralData && (
              <Button
                size="sm"
                variant="outline-secondary"
                onClick={() => void handleCopyAllOral()}
              >
                <i className="bi bi-clipboard me-1" aria-hidden="true" />
                {oralCopied ? 'کپی شد ✓' : 'کپی همه'}
              </Button>
            )}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {oralError && <Alert variant="danger">{oralError}</Alert>}
          {oralLoading && (
            <div className="text-center py-4">در حال تحلیل ساختار کد و طراحی سوالات دفاع...</div>
          )}
          {oralData && (
            <div className="d-flex flex-column gap-3">
              <Alert variant="info" className="mb-0 small">
                این سوالات به‌صورت خودکار بر اساس توابع، حلقه‌ها، شرط‌ها و ساختارهای خاص کد همین دانشجو
                تولید شده‌اند تا در جلسه ۲ دقیقه‌ای بررسی اصالت از او پرسیده شوند.
              </Alert>
              {oralData.questions.map((q, idx) => {
                const isExpanded = Boolean(expandedExpectedAnswers[idx]);
                return (
                  <div
                    key={`${q.file_name ?? 'code'}-${q.line}-${q.question}`}
                    className="border rounded p-3 bg-body-tertiary"
                  >
                    <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                      <Badge bg="secondary">
                        {q.file_name ? `${q.file_name}:${q.line}` : `خط ${q.line}`}
                      </Badge>
                      {q.snippet && (
                        <code dir="ltr" className="small text-primary">
                          {q.snippet}
                        </code>
                      )}
                    </div>
                    <div className="fw-semibold mb-2">{q.question}</div>
                    {q.expected_answer && (
                      <div>
                        <Button
                          size="sm"
                          variant="link"
                          className="p-0 small text-decoration-none"
                          onClick={() =>
                            setExpandedExpectedAnswers((prev) => ({
                              ...prev,
                              [idx]: !isExpanded,
                            }))
                          }
                        >
                          {isExpanded ? '▾ پنهان کردن معیار پاسخ درست' : '◂ نمایش معیار پاسخ درست'}
                        </Button>
                        {isExpanded && (
                          <div className="mt-1 p-2 rounded border bg-body small text-muted">
                            {q.expected_answer}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {canEdit && (
                <div className="border-top pt-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
                  <span className="small text-muted">ثبت مستقیم نتیجه جلسه دفاع شفاهی:</span>
                  <div className="d-flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline-info"
                      disabled={oralVerdictSaving}
                      onClick={() =>
                        void handleQuickVerdictFromOral(oralData.submission_id, 'oral_invited')
                      }
                    >
                      دعوت به دفاع
                    </Button>
                    <Button
                      size="sm"
                      variant="outline-success"
                      disabled={oralVerdictSaving}
                      onClick={() =>
                        void handleQuickVerdictFromOral(oralData.submission_id, 'cleared')
                      }
                    >
                      تأیید اصالت (تبرئه)
                    </Button>
                    <Button
                      size="sm"
                      variant="outline-danger"
                      disabled={oralVerdictSaving}
                      onClick={() =>
                        void handleQuickVerdictFromOral(oralData.submission_id, 'confirmed')
                      }
                    >
                      تخلف تأییدشده
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Modal.Body>
      </Modal>

      {/* Reference / AI Canary Diff Modal */}
      <Modal
        show={refDiffLoading || refDiffData !== null || refDiffError !== null}
        size="xl"
        onHide={() => {
          setRefDiffData(null);
          setRefDiffError(null);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5">
            مقایسه کد دانشجو با راه‌حل مرجع / قناری AI
            {refDiffData &&
              ` — ${formatStudentName(refDiffData.user_id, refDiffData.user_name, refDiffData.uid)} (${refDiffData.qid})`}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {refDiffError && <Alert variant="danger">{refDiffError}</Alert>}
          {refDiffLoading && <div className="text-center py-4">در حال بارگذاری کدهای مرجع...</div>}
          {refDiffData && refDiffData.references.length === 0 && (
            <Alert variant="info">
              فایل <code>tests/solution.py</code> یا <code>tests/ai_canaries/*.py</code> برای این
              سوال تعریف نشده است.
            </Alert>
          )}
          {refDiffData && refDiffData.references.length > 0 && (
            <>
              <div className="d-flex align-items-center gap-2 mb-3">
                <Form.Label htmlFor="ref-diff-select" className="mb-0 small text-muted">
                  مقایسه با:
                </Form.Label>
                <Form.Select
                  id="ref-diff-select"
                  size="sm"
                  style={{ width: 'auto' }}
                  value={selectedRefIdx}
                  onChange={(e) => setSelectedRefIdx(Number(e.target.value))}
                >
                  {refDiffData.references.map((ref, idx) => (
                    <option key={ref.file_name} value={idx}>
                      {ref.label} — AST {ref.ast_similarity}٪ | Containment {ref.containment}٪
                      {ref.identifier_jaccard > 0 ? ` | شناسه‌ها ${ref.identifier_jaccard}٪` : ''}
                    </option>
                  ))}
                </Form.Select>
              </div>
              {run(() => {
                const activeRef =
                  refDiffData.references[
                    Math.min(selectedRefIdx, refDiffData.references.length - 1)
                  ];
                const studentFiles =
                  refDiffData.student_files && refDiffData.student_files.length > 0
                    ? refDiffData.student_files
                    : [{ name: refDiffData.file_name, code: refDiffData.student_code }];
                const activeStudentFile =
                  studentFiles[Math.min(refStudentFileIdx, studentFiles.length - 1)];
                const matchedStudentLines =
                  activeRef.matched_lines.by_file &&
                  Object.hasOwn(activeRef.matched_lines.by_file, activeStudentFile.name)
                    ? activeRef.matched_lines.by_file[activeStudentFile.name]
                    : refStudentFileIdx === 0
                      ? activeRef.matched_lines.student
                      : [];
                return (
                  <>
                    {activeRef.shared_identifiers.length > 0 && (
                      <div className="mb-2 small">
                        <span className="text-muted me-1">شناسه‌های غیرمعمول مشترک:</span>
                        {activeRef.shared_identifiers.map((id) => (
                          <Badge key={id} bg="warning" text="dark" className="me-1">
                            <code>{id}</code>
                          </Badge>
                        ))}
                      </div>
                    )}
                    <div className="row g-3">
                      <div className="col-md-6">
                        <div className="d-flex align-items-center justify-content-between gap-2 fw-semibold small mb-1">
                          <span>
                            کد دانشجو (<code>{activeStudentFile.name}</code>)
                          </span>
                          {studentFiles.length > 1 && (
                            <Form.Select
                              size="sm"
                              aria-label="انتخاب فایل دانشجو"
                              style={{ width: 'auto' }}
                              value={refStudentFileIdx}
                              onChange={(e) => setRefStudentFileIdx(Number(e.target.value))}
                            >
                              {studentFiles.map((f, idx) => (
                                <option key={f.name} value={idx}>
                                  {f.name}
                                </option>
                              ))}
                            </Form.Select>
                          )}
                        </div>
                        <CodeLinesView
                          code={activeStudentFile.code}
                          highlightedLines={matchedStudentLines}
                        />
                      </div>
                      <div className="col-md-6">
                        <div className="fw-semibold small mb-1">
                          {activeRef.label} (<code>{activeRef.file_name}</code>)
                        </div>
                        <CodeLinesView
                          code={activeRef.code}
                          highlightedLines={activeRef.matched_lines.reference}
                        />
                      </div>
                    </div>
                  </>
                );
              })}
            </>
          )}
        </Modal.Body>
      </Modal>

      {/* Guided TA Case Inspector & Verify Modal */}
      <Modal
        show={reviewingSignal !== null}
        size="xl"
        centered
        onHide={() => setReviewingSignal(null)}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5 d-flex flex-wrap align-items-center gap-2">
            <span>پرونده بررسی ارسال</span>
            {reviewingSignal && (
              <>
                <span className="text-primary">
                  {formatStudentName(
                    reviewingSignal.user_id,
                    reviewingSignal.user_name,
                    reviewingSignal.uid,
                  )}
                </span>
                <code className="fs-6">{reviewingSignal.qid}</code>
                <RiskBadge score={reviewingSignal.risk_score} />
              </>
            )}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {reviewingSignal &&
            run(() => {
              const axes = getSignalAxes(reviewingSignal);
              const factors = getSignalFactors(reviewingSignal);
              const matchedPeers =
                pairsByQuestionUser.get(
                  `${reviewingSignal.question_id}:${reviewingSignal.user_id}`,
                ) ?? [];
              const summary = buildRowSummary(reviewingSignal);
              const hasRef =
                questionHasReference.has(reviewingSignal.question_id) ||
                reviewingSignal.solution_similarity >= 50 ||
                reviewingSignal.ai_canary_similarity >= 50;
              const activeSecs =
                reviewingSignal.active_solve_seconds ?? reviewingSignal.solve_seconds;
              const inspectorName = formatStudentName(
                reviewingSignal.user_id,
                reviewingSignal.user_name,
                reviewingSignal.uid,
              );
              const hasProcessWarning =
                reviewingSignal.craft_ineligible_reason === 'process_risk' ||
                factors.some(
                  (f) =>
                    f.code === 'cohort_linear_process_anomaly' ||
                    f.code === 'linear_transcription_standalone' ||
                    f.code === 'ultra_fast_active',
                );

              return (
                <div className="d-flex flex-column gap-3">
                  {/* Plain-Persian 1-Glance Summary */}
                  <div
                    className={`border rounded p-3 ${
                      reviewingSignal.risk_score >= 65
                        ? 'border-danger bg-danger bg-opacity-10'
                        : reviewingSignal.risk_score >= 35 || hasProcessWarning
                          ? 'border-warning bg-warning bg-opacity-10'
                          : 'border-success bg-success bg-opacity-10'
                    }`}
                  >
                    <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
                      <div className="fw-bold">{summary.headlineFa}</div>
                      {(reviewingSignal.submission_score ?? 0) >= 0.9999 && (
                        <Badge bg={reviewingSignal.craft_verified ? 'success' : 'secondary'}>
                          {reviewingSignal.craft_verified
                            ? 'نشان VS Code: فعال ✓'
                            : formatCraftReasonForStaff(reviewingSignal.craft_ineligible_reason)}
                        </Badge>
                      )}
                    </div>
                    <div className="small text-body-secondary">
                      <strong>راهنمای تصمیم:</strong> {summary.verdictGuideFa}
                    </div>
                  </div>

                  {/* Collusion Role & Directionality Breakdown */}
                  {summary.collusionRoleSummary && (
                    <div
                      className={`sh-int-role-card ${
                        summary.collusionRoleSummary.role === 'probable_copier'
                          ? 'is-copier'
                          : summary.collusionRoleSummary.role === 'probable_source'
                            ? 'is-source'
                            : ''
                      }`}
                    >
                      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                        <div className="d-flex flex-wrap align-items-center gap-2">
                          <span
                            className={`sh-int-chip ${
                              summary.collusionRoleSummary.badgeTone === 'copier'
                                ? 'sh-int-chip-copier'
                                : summary.collusionRoleSummary.badgeTone === 'source'
                                  ? 'sh-int-chip-source'
                                  : summary.collusionRoleSummary.badgeTone === 'danger'
                                    ? 'sh-int-chip-danger'
                                    : 'sh-int-chip-warning'
                            }`}
                          >
                            {summary.collusionRoleSummary.badgeLabelFa}
                          </span>
                          <span className="small fw-semibold">
                            طرف مقابل: {summary.collusionRoleSummary.peerName ?? 'نامشخص'}
                            {summary.collusionRoleSummary.timeDeltaLabelFa
                              ? ` (${summary.collusionRoleSummary.timeDeltaLabelFa})`
                              : ''}
                          </span>
                        </div>
                        <span className="small text-muted">
                          امتیاز اصالت نگارش: خود{' '}
                          <strong>{summary.collusionRoleSummary.authorshipScoreSelf}</strong> در
                          برابر هم‌کلاسی{' '}
                          <strong>{summary.collusionRoleSummary.authorshipScorePeer}</strong>
                        </span>
                      </div>
                      <div className="d-flex flex-wrap gap-1 mb-1">
                        {summary.collusionRoleSummary.reasonsFa.map((r) => (
                          <span key={r} className="sh-int-chip sh-int-chip-neutral">
                            {r}
                          </span>
                        ))}
                      </div>
                      <div className="small text-body-secondary">
                        <strong>تأثیر در نمره ریسک و نشان:</strong>{' '}
                        {summary.collusionRoleSummary.scoreImpactFa}
                      </div>
                    </div>
                  )}

                  {/* Step-by-Step Checklist & 1-Click Tools */}
                  <div className="row g-3">
                    <div className="col-lg-6">
                      <div className="border rounded p-3 h-100 bg-body-tertiary">
                        <h3 className="h6 fw-bold mb-2">
                          <i className="bi bi-list-check me-1 text-primary" aria-hidden="true" />
                          الان چه چیزهایی را بررسی کنم؟
                        </h3>
                        <ul className="list-unstyled small mb-3 d-flex flex-column gap-1">
                          {summary.whatToCheckSteps.map((step) => (
                            <li key={step}>{step}</li>
                          ))}
                        </ul>
                        <div className="d-flex flex-wrap gap-2">
                          {reviewingSignal.workspace_id && (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                void openWorkspaceReplay(
                                  reviewingSignal.workspace_id!,
                                  `${inspectorName} — ${reviewingSignal.qid}`,
                                  reviewingSignal,
                                )
                              }
                            >
                              <i className="bi bi-play-circle me-1" aria-hidden="true" />
                              بازپخش مرحله‌به‌مرحله کد
                            </Button>
                          )}
                          {matchedPeers.map((peer) => (
                            <Button
                              key={peer.pairId}
                              size="sm"
                              variant="outline-danger"
                              onClick={() => void openPairDiff(peer.pairId)}
                            >
                              <i className="bi bi-people me-1" aria-hidden="true" />
                              مقایسه با {peer.peerName} ({peer.astSimilarity}٪)
                            </Button>
                          ))}
                          {reviewingSignal.submission_id && hasRef && (
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              onClick={() => void openReferenceDiff(reviewingSignal.submission_id!)}
                            >
                              <i className="bi bi-file-diff me-1" aria-hidden="true" />
                              مقایسه با مرجع / AI
                            </Button>
                          )}
                          {reviewingSignal.submission_id && (
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              onClick={() =>
                                void openOralDefense(
                                  reviewingSignal.submission_id!,
                                  reviewingSignal.user_id,
                                )
                              }
                            >
                              <i className="bi bi-chat-left-quote me-1" aria-hidden="true" />
                              سوالات دفاع شفاهی
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            onClick={() => {
                              setReviewingSignal(null);
                              setDrawerUserId(reviewingSignal.user_id);
                            }}
                          >
                            <i className="bi bi-person-lines-fill me-1" aria-hidden="true" />
                            همه سوالات این دانشجو
                          </Button>
                        </div>
                      </div>
                    </div>

                    {/* 4 Authenticity Axes */}
                    <div className="col-lg-6">
                      <div className="border rounded p-3 h-100">
                        <h3 className="h6 fw-bold mb-2">
                          <i
                            className="bi bi-bar-chart-steps me-1 text-primary"
                            aria-hidden="true"
                          />
                          تحلیل ۴ محور اصالت فرآیند
                        </h3>
                        <div className="d-flex flex-column gap-2">
                          {axes.map((ax) => (
                            <div key={ax.key} className="small">
                              <div className="d-flex justify-content-between mb-1">
                                <span className="fw-semibold">{ax.label}</span>
                                <span className="text-muted">
                                  {ax.score != null ? `${ax.score}٪` : 'ناموجود'}
                                </span>
                              </div>
                              <div className="progress mb-1" style={{ height: '6px' }}>
                                <div
                                  className={`progress-bar ${
                                    ax.status === 'good'
                                      ? 'bg-success'
                                      : ax.status === 'warn'
                                        ? 'bg-warning'
                                        : ax.status === 'bad'
                                          ? 'bg-danger'
                                          : 'bg-secondary'
                                  }`}
                                  style={{ width: `${ax.score ?? 100}%` }}
                                />
                              </div>
                              <div className="text-body-secondary" style={{ fontSize: '0.75rem' }}>
                                {ax.details.join(' · ')}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {summary.telemetrySummary.renameEvidence && (
                    <RenameEvidenceCard
                      evidence={summary.telemetrySummary.renameEvidence}
                      directionLabel={
                        summary.topPeer
                          ? `${summary.topPeer.peerName} → دانشجو`
                          : 'هم‌کلاسی → دانشجو'
                      }
                    />
                  )}

                  {/* Key VS Code + Server Forensics Grid */}
                  <div className="border rounded p-3">
                    <h3 className="h6 fw-bold mb-2">خلاصه داده‌های VS Code و سرور</h3>
                    <div className="row g-2 small text-center">
                      <div className="col-6 col-md-3">
                        <div className="border rounded p-2 bg-body-tertiary">
                          <div className="text-muted">تایپ مستقیم</div>
                          <div className="fw-bold fs-6">
                            {reviewingSignal.total_typed_chars.toLocaleString('fa-IR')} حرف
                          </div>
                        </div>
                      </div>
                      <div className="col-6 col-md-3">
                        <div className="border rounded p-2 bg-body-tertiary">
                          <div className="text-muted">Paste قبل از قبولی</div>
                          <div
                            className={`fw-bold fs-6 ${
                              reviewingSignal.total_pasted_chars >= 60 &&
                              !summary.telemetrySummary.selfCopyVerifiedClean
                                ? 'text-danger'
                                : ''
                            }`}
                          >
                            {reviewingSignal.total_pasted_chars.toLocaleString('fa-IR')} (بیشینه{' '}
                            {reviewingSignal.max_single_paste_chars.toLocaleString('fa-IR')})
                          </div>
                        </div>
                      </div>
                      <div className="col-6 col-md-3">
                        <div className="border rounded p-2 bg-body-tertiary">
                          <div className="text-muted">جهش واقعی سمت سرور</div>
                          <div
                            className={`fw-bold fs-6 ${
                              summary.telemetrySummary.prePassNovelJump >= 160
                                ? 'text-warning-emphasis'
                                : ''
                            }`}
                          >
                            +{summary.telemetrySummary.prePassNovelJump.toLocaleString('fa-IR')}{' '}
                            کاراکتر
                          </div>
                        </div>
                      </div>
                      <div className="col-6 col-md-3">
                        <div className="border rounded p-2 bg-body-tertiary">
                          <div className="text-muted">اسنپ‌شات / ترمینال / زمان</div>
                          <div className="fw-bold fs-6">
                            {reviewingSignal.snapshot_count} / {reviewingSignal.terminal_runs} /{' '}
                            {formatDuration(activeSecs)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {(factors.length > 0 ||
                      reviewingSignal.ai_signals_json.length > 0 ||
                      summary.telemetrySummary.syllabusViolations.length > 0 ||
                      summary.telemetrySummary.driftDetails.length > 0 ||
                      summary.telemetrySummary.postPassPaste > 0 ||
                      summary.telemetrySummary.reclassifiedSelfPasteChars > 0) && (
                      <div className="mt-3 pt-2 border-top d-flex flex-wrap gap-1 small">
                        {factors.map((f) => (
                          <span
                            key={`${f.code}-${f.label}`}
                            className={`sh-int-chip ${
                              f.severity === 'critical' || f.severity === 'high'
                                ? 'sh-int-chip-danger'
                                : f.severity === 'medium'
                                  ? 'sh-int-chip-warning'
                                  : f.severity === 'mitigating'
                                    ? 'sh-int-chip-success'
                                    : 'sh-int-chip-neutral'
                            }`}
                          >
                            {f.label}{' '}
                            <span className="text-nowrap" dir="ltr">
                              ({f.delta > 0 ? `+${f.delta}` : f.delta})
                            </span>
                          </span>
                        ))}
                        {summary.telemetrySummary.postPassPaste > 0 && (
                          <span className="sh-int-chip sh-int-chip-neutral">
                            Paste پس از قبولی اول:{' '}
                            {summary.telemetrySummary.postPassPaste.toLocaleString('fa-IR')} کاراکتر
                          </span>
                        )}
                        {summary.telemetrySummary.selfCopiedChars > 0 && (
                          <span className="sh-int-chip sh-int-chip-neutral">
                            کپی خطوط قبلی خود دانشجو:{' '}
                            {summary.telemetrySummary.selfCopiedChars.toLocaleString('fa-IR')}{' '}
                            کاراکتر
                          </span>
                        )}
                        {summary.telemetrySummary.reclassifiedSelfPasteChars > 0 && (
                          <span className="sh-int-chip sh-int-chip-success">
                            جابه‌جایی/تکرار کد خود (تایید سرور بدون جریمه):{' '}
                            {summary.telemetrySummary.reclassifiedSelfPasteChars.toLocaleString(
                              'fa-IR',
                            )}{' '}
                            کاراکتر
                          </span>
                        )}
                        {reviewingSignal.ai_signals_json.map((ai) => (
                          <span
                            key={`${ai.code}-${ai.line ?? 0}-${ai.label}`}
                            className="sh-int-chip sh-int-chip-info"
                          >
                            {ai.label}
                            {ai.line ? ` (خط ${ai.line})` : ''}
                          </span>
                        ))}
                        {summary.telemetrySummary.driftDetails.map((d) => (
                          <span key={d} className="sh-int-chip sh-int-chip-warning">
                            تغییر سبک: {d}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Decision Form */}
                  {canEdit && (
                    <div className="border rounded p-3 bg-body-tertiary">
                      <h3 className="h6 fw-bold mb-2">ثبت تصمیم نهایی کادر آموزشی</h3>
                      <Form.Group className="mb-2">
                        <Form.Select
                          size="sm"
                          value={sigReviewStatus}
                          onChange={(e) => setSigReviewStatus(e.target.value as SignalReviewStatus)}
                        >
                          <option value="unreviewed">بررسی‌نشده (تصمیم‌گیری نشده)</option>
                          <option value="oral_invited">
                            دعوت به دفاع شفاهی (نشان و تاج موقتاً بسته بماند)
                          </option>
                          <option value="suspicious">
                            مشکوک / نیازمند پیگیری بیشتر (نشان و تاج بسته بماند)
                          </option>
                          <option value="confirmed">
                            تخلف تأییدشده (لغو قطعی نشان و تاج‌های سوال)
                          </option>
                          <option value="cleared">
                            تبرئه‌شده — سالم است (بازگشت فوری نشان VS Code و تاج‌ها)
                          </option>
                        </Form.Select>
                      </Form.Group>
                      <div className="d-flex flex-wrap gap-1 mb-2">
                        {[
                          'در دفاع شفاهی منطق کد را کامل توضیح داد.',
                          'راه‌حل را پیش‌تر روی کاغذ/ادیتور دیگر آماده کرده بود و منطق کد را کامل توضیح داد.',
                          'کپی/جابه‌جایی کد خودش یا ورودی تست بود.',
                          'در بازپخش کل کد یکجا Paste شده و نتوانست توضیح دهد.',
                          'ساختار شرطی را با هم‌کلاسی مشترک کپی کرده بود.',
                        ].map((presetNote) => (
                          <Button
                            key={presetNote}
                            type="button"
                            size="sm"
                            variant="outline-secondary"
                            className="py-0 px-2"
                            style={{ fontSize: '0.73rem' }}
                            onClick={() =>
                              setSigReviewNotes((prev) =>
                                prev.trim() ? `${prev.trim()}؛ ${presetNote}` : presetNote,
                              )
                            }
                          >
                            + {presetNote}
                          </Button>
                        ))}
                      </div>
                      <Form.Group className="mb-3">
                        <Form.Label className="small">یادداشت محرمانه کادر آموزشی:</Form.Label>
                        <Form.Control
                          as="textarea"
                          rows={2}
                          size="sm"
                          placeholder="دلیل تصمیم را کوتاه بنویسید تا سایر TAها و استاد در جریان باشند..."
                          value={sigReviewNotes}
                          onChange={(e) => setSigReviewNotes(e.target.value)}
                        />
                      </Form.Group>
                      <div className="d-flex justify-content-end gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setReviewingSignal(null)}
                        >
                          بستن
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={savingSignalReview}
                          onClick={() => void saveSignalReview()}
                        >
                          {savingSignalReview ? 'در حال ذخیره...' : 'ثبت تصمیم نهایی'}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
        </Modal.Body>
      </Modal>

      {/* Assessment Integrity Settings & AI Canary Reference Manager Modal */}
      <Modal show={showSettingsModal} size="lg" onHide={() => setShowSettingsModal(false)}>
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5">
            تنظیمات امتیازدهی، سرفصل (Syllabus Policy) و قناری‌های AI
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div className="border rounded p-3 mb-3">
            <h3 className="h6 mb-2">پروفایل وزن‌دهی تکلیف (Scoring Preset)</h3>
            <Form.Select
              size="sm"
              className="mb-2"
              value={scoringPreset}
              onChange={(e) => setScoringPreset(e.target.value as ScoringPreset)}
            >
              <option value="standard_homework">استاندارد تمرین منزل (پیش‌فرض)</option>
              <option value="local_ide_allowed">
                آزاد با ادیتور لوکال / آپلود (بدون جریمه Paste و زمان)
              </option>
              <option value="week1_short_code">تمرین هفته اول / کد کوتاه (کاهش حساسیت AST)</option>
              <option value="ai_assisted_allowed">
                استفاده مجاز از AI (سیگنال‌های AI صرفاً اطلاع‌رسانی)
              </option>
            </Form.Select>
            <Form.Check
              type="switch"
              id="settings-is-baseline"
              label="تنظیم این تکلیف به عنوان لنگر تمرین کلاسی حضوری (Baseline)"
              className="small mb-2"
              checked={isBaseline}
              onChange={(e) => setIsBaseline(e.target.checked)}
            />
            <Form.Check
              type="switch"
              id="settings-auto-analysis"
              label="تحلیل خودکار اصالت برای این تکلیف فعال باشد (بعد از ارسال‌ها و پس از مهلت)"
              className="small mb-2"
              checked={autoAnalysisEnabled}
              onChange={(e) => setAutoAnalysisEnabled(e.target.checked)}
            />
            <Form.Check
              type="switch"
              id="settings-require-craft-crowns"
              label="شرط نشان کدنویسی در VS Code + رعایت سیلابس برای تاج‌های بالای سوال و First Blood"
              className="small mb-3"
              checked={requireVerifiedCraftForCrowns}
              onChange={(e) => setRequireVerifiedCraftForCrowns(e.target.checked)}
            />

            <div className="mb-3 p-2 bg-body-tertiary rounded border">
              <div className="small fw-semibold mb-2">
                تنظیم سریع بر اساس مرحله سرفصل تدریس‌شده تا این تمرین:
              </div>
              <div className="d-flex flex-wrap gap-1">
                {SYLLABUS_STAGE_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    size="sm"
                    variant="outline-secondary"
                    title={preset.description}
                    onClick={() => {
                      setAllowedConstructs([...preset.allowed]);
                      setDisallowedConstructs([...preset.disallowed]);
                    }}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>

            <h4 className="small fw-semibold mb-2">
              ساختارهای تدریس‌شده / مجاز در این تکلیف (معاف از جریمه AI/سرفصل):
            </h4>
            <div className="d-flex flex-wrap gap-3 mb-3">
              {SYLLABUS_CONSTRUCT_OPTIONS.map((opt) => {
                const checked = allowedConstructs.includes(opt.code);
                return (
                  <Form.Check
                    key={opt.code}
                    type="checkbox"
                    id={`allow-construct-${opt.code}`}
                    label={opt.label}
                    className="small"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setAllowedConstructs((prev) => [...new Set([...prev, opt.code])]);
                        setDisallowedConstructs((prev) => prev.filter((c) => c !== opt.code));
                      } else {
                        setAllowedConstructs((prev) => prev.filter((c) => c !== opt.code));
                      }
                    }}
                  />
                );
              })}
            </div>

            <h4 className="small fw-semibold mb-2 text-danger">
              ساختارهای ممنوعه / تدریس‌نشده (هشدار به دانشجو + گزارش در پنل استاد):
            </h4>
            <div className="d-flex flex-wrap gap-3 mb-3">
              {SYLLABUS_CONSTRUCT_OPTIONS.map((opt) => {
                const checked = disallowedConstructs.includes(opt.code);
                return (
                  <Form.Check
                    key={`disallow-${opt.code}`}
                    type="checkbox"
                    id={`disallow-construct-${opt.code}`}
                    label={opt.label}
                    className="small"
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setDisallowedConstructs((prev) => [...new Set([...prev, opt.code])]);
                        setAllowedConstructs((prev) => prev.filter((c) => c !== opt.code));
                      } else {
                        setDisallowedConstructs((prev) => prev.filter((c) => c !== opt.code));
                      }
                    }}
                  />
                );
              })}
            </div>

            {questionOptions.length > 0 && (
              <div className="border-top pt-3 mb-3">
                <h4 className="small fw-semibold mb-2">
                  تنظیمات اختصاصی هر سوال (استثناء روی قانون کلی تمرین):
                </h4>
                <Form.Select
                  size="sm"
                  className="mb-2"
                  value={overrideQuestionId}
                  onChange={(e) => setOverrideQuestionId(e.target.value)}
                >
                  {questionOptions.map((qOpt) => (
                    <option key={qOpt.question_id} value={qOpt.question_id}>
                      {qOpt.qid} {qOpt.question_title ? `— ${qOpt.question_title}` : ''}
                    </option>
                  ))}
                </Form.Select>
                {overrideQuestionId &&
                  run(() => {
                    const cur = questionConstructOverrides[overrideQuestionId] ?? {
                      allowed: [],
                      disallowed: [],
                    };
                    const setCur = (next: { allowed: string[]; disallowed: string[] }) => {
                      setQuestionConstructOverrides((prev) => {
                        const copy = { ...prev };
                        if (next.allowed.length === 0 && next.disallowed.length === 0) {
                          delete copy[overrideQuestionId];
                        } else {
                          copy[overrideQuestionId] = next;
                        }
                        return copy;
                      });
                    };
                    return (
                      <div className="p-2 bg-body-tertiary rounded border small">
                        <div className="fw-semibold text-success mb-1">مجاز فقط برای این سوال:</div>
                        <div className="d-flex flex-wrap gap-2 mb-2">
                          {SYLLABUS_CONSTRUCT_OPTIONS.map((opt) => (
                            <Form.Check
                              key={`q-allow-${opt.code}`}
                              type="checkbox"
                              id={`q-allow-${overrideQuestionId}-${opt.code}`}
                              label={opt.label}
                              checked={cur.allowed.includes(opt.code)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setCur({
                                    allowed: [...new Set([...cur.allowed, opt.code])],
                                    disallowed: cur.disallowed.filter((c) => c !== opt.code),
                                  });
                                } else {
                                  setCur({
                                    allowed: cur.allowed.filter((c) => c !== opt.code),
                                    disallowed: cur.disallowed,
                                  });
                                }
                              }}
                            />
                          ))}
                        </div>
                        <div className="fw-semibold text-danger mb-1">ممنوع فقط برای این سوال:</div>
                        <div className="d-flex flex-wrap gap-2">
                          {SYLLABUS_CONSTRUCT_OPTIONS.map((opt) => (
                            <Form.Check
                              key={`q-disallow-${opt.code}`}
                              type="checkbox"
                              id={`q-disallow-${overrideQuestionId}-${opt.code}`}
                              label={opt.label}
                              checked={cur.disallowed.includes(opt.code)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setCur({
                                    allowed: cur.allowed.filter((c) => c !== opt.code),
                                    disallowed: [...new Set([...cur.disallowed, opt.code])],
                                  });
                                } else {
                                  setCur({
                                    allowed: cur.allowed,
                                    disallowed: cur.disallowed.filter((c) => c !== opt.code),
                                  });
                                }
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                {Object.keys(questionConstructOverrides).length > 0 && (
                  <div className="mt-2 d-flex flex-wrap gap-2">
                    {Object.entries(questionConstructOverrides).map(([qidKey, ov]) => {
                      const qMeta = questionOptions.find((o) => o.question_id === qidKey);
                      const parts: string[] = [];
                      if (ov.allowed.length > 0) {
                        parts.push(
                          `مجاز: ${ov.allowed.map((c) => SYLLABUS_CONSTRUCT_LABELS[c] ?? c).join('، ')}`,
                        );
                      }
                      if (ov.disallowed.length > 0) {
                        parts.push(
                          `ممنوع: ${ov.disallowed.map((c) => SYLLABUS_CONSTRUCT_LABELS[c] ?? c).join('، ')}`,
                        );
                      }
                      return (
                        <Badge
                          key={qidKey}
                          bg="secondary"
                          className="d-inline-flex align-items-center gap-1 fw-normal py-1 px-2"
                        >
                          <span>
                            {qMeta?.qid ?? qidKey}: {parts.join(' | ')}
                          </span>
                          <button
                            type="button"
                            className="btn-close btn-close-white"
                            style={{ fontSize: '0.55rem' }}
                            aria-label="حذف استثناء"
                            onClick={() => {
                              setQuestionConstructOverrides((prev) => {
                                const next = { ...prev };
                                delete next[qidKey];
                                return next;
                              });
                            }}
                          />
                        </Badge>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="d-flex justify-content-end">
              <Button
                size="sm"
                variant="primary"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings()}
              >
                {savingSettings ? 'در حال ذخیره...' : 'ذخیره تنظیمات تکلیف'}
              </Button>
            </div>
          </div>

          <div className="border rounded p-3">
            <h3 className="h6 mb-2">مدیریت پاسخ مرجع و کدهای قناری AI (ذخیره در دیتابیس)</h3>
            <div className="row g-2 mb-2">
              <div className="col-md-4">
                <Form.Select
                  size="sm"
                  value={newRefQuestionId}
                  onChange={(e) => setNewRefQuestionId(e.target.value)}
                >
                  {questionOptions.map((q) => (
                    <option key={q.question_id} value={q.question_id}>
                      {q.qid}
                    </option>
                  ))}
                </Form.Select>
              </div>
              <div className="col-md-3">
                <Form.Select
                  size="sm"
                  value={newRefKind}
                  onChange={(e) => setNewRefKind(e.target.value as 'solution' | 'ai_canary')}
                >
                  <option value="ai_canary">قناری AI (ChatGPT/DeepSeek/...)</option>
                  <option value="solution">راه‌حل مرجع استاد</option>
                </Form.Select>
              </div>
              <div className="col-md-5">
                <Form.Control
                  size="sm"
                  type="text"
                  placeholder="برچسب (مثلاً ChatGPT-4o فارسی)"
                  value={newRefLabel}
                  onChange={(e) => setNewRefLabel(e.target.value)}
                />
              </div>
            </div>
            <Form.Control
              as="textarea"
              rows={4}
              size="sm"
              dir="ltr"
              className="font-monospace mb-2"
              placeholder="# Paste Python reference or AI canary code here..."
              value={newRefCode}
              onChange={(e) => setNewRefCode(e.target.value)}
            />
            <div className="d-flex justify-content-end mb-3">
              <Button
                size="sm"
                variant="success"
                disabled={
                  savingRef || !newRefQuestionId || !newRefLabel.trim() || !newRefCode.trim()
                }
                onClick={() => void handleAddQuestionReference()}
              >
                {savingRef ? 'در حال افزودن...' : 'افزودن کد مرجع / قناری'}
              </Button>
            </div>

            {questionReferences.length > 0 && (
              <div className="table-responsive">
                <table className="table table-sm align-middle mb-0">
                  <thead>
                    <tr>
                      <th>سوال</th>
                      <th>نوع</th>
                      <th>برچسب</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {questionReferences.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <code>{r.qid}</code>
                        </td>
                        <td>
                          <Badge bg={r.kind === 'ai_canary' ? 'danger' : 'primary'}>
                            {r.kind === 'ai_canary' ? 'قناری AI' : 'مرجع'}
                          </Badge>
                        </td>
                        <td className="small">{r.label}</td>
                        <td>
                          <Button
                            size="sm"
                            variant="outline-danger"
                            className="py-0 px-2"
                            onClick={() => void handleDeleteQuestionReference(r.id)}
                          >
                            حذف
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Modal.Body>
      </Modal>

      {/* Multi-Student Cluster Timeline Modal */}
      <Modal
        show={clusterTimelineLoading || clusterTimeline !== null || clusterTimelineError !== null}
        size="xl"
        onHide={() => {
          setClusterTimeline(null);
          setClusterTimelineError(null);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5 d-flex align-items-center gap-2 flex-wrap">
            <span>
              تایم‌لاین مشترک اعضای خوشه
              {clusterTimeline && ` ${clusterTimeline.cluster_id} — ${clusterTimeline.qid}`}
            </span>
            {clusterTimeline && (
              <a
                href={`${baseUrl}/cluster/${clusterTimeline.question_id}/${clusterTimeline.cluster_id}/report${blindMode ? '?blind=1' : ''}`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm btn-outline-secondary"
              >
                <i className="bi bi-printer me-1" aria-hidden="true" />
                چاپ پرونده کامل خوشه (PDF)
              </a>
            )}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {clusterTimelineError && <Alert variant="danger">{clusterTimelineError}</Alert>}
          {clusterTimelineLoading && (
            <div className="text-center py-4">در حال بارگذاری تایم‌لاین اعضای خوشه...</div>
          )}
          {clusterTimeline && (
            <>
              <p className="small text-muted">
                خطوط عمودی نقطه‌چین زمان ارسال (Submit) و دایره‌های قرمز جهش ناگهانی کاراکتر (≥ ۸۰
                کاراکتر) را روی محور زمانی مشترک نشان می‌دهند.
              </p>
              <ClusterTimelineSvg data={clusterTimeline} formatName={formatStudentName} />
              <div className="table-responsive mt-3">
                <table className="table table-sm align-middle mb-0">
                  <thead>
                    <tr>
                      <th>دانشجو</th>
                      <th>زمان ارسال</th>
                      <th>اسنپ‌شات‌ها</th>
                      <th>رویدادهای Paste</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clusterTimeline.members.map((m) => (
                      <tr key={m.user_id}>
                        <td className="fw-semibold">
                          {formatStudentName(m.user_id, m.name, m.uid)}
                        </td>
                        <td className="small">
                          {new Date(m.submitted_at).toLocaleString('fa-IR')}
                        </td>
                        <td>{m.snapshots.length}</td>
                        <td className="small">
                          {m.paste_events.length === 0 ? (
                            <span className="text-muted">۰</span>
                          ) : (
                            m.paste_events.map((pe) => (
                              <Badge
                                key={`${m.user_id}-${pe.created_at}`}
                                bg="danger"
                                className="me-1"
                              >
                                +{pe.pasted_chars}
                              </Badge>
                            ))
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Modal.Body>
      </Modal>

      {/* Student Case Drawer */}
      <Offcanvas
        dir="rtl"
        placement="end"
        show={drawerUserId !== null}
        style={{ width: '560px', maxWidth: '95vw' }}
        onHide={() => setDrawerUserId(null)}
      >
        {drawerUserId &&
          run(() => {
            const userSignals = signals.filter((s) => s.user_id === drawerUserId);
            const firstSig = userSignals.at(0);
            const userAuditLogs = auditLogs.filter(
              (l) => l.user_id_a === drawerUserId || l.user_id_b === drawerUserId,
            );
            const displayName = firstSig
              ? formatStudentName(drawerUserId, firstSig.user_name, firstSig.uid)
              : formatStudentName(drawerUserId, null, drawerUserId);
            const displayUid = firstSig
              ? formatStudentUid(drawerUserId, firstSig.uid)
              : formatStudentUid(drawerUserId, drawerUserId);

            return (
              <>
                <Offcanvas.Header closeButton>
                  <Offcanvas.Title as="h2" className="h5">
                    پرونده جامع دانشجو — {displayName}{' '}
                    <span className="text-muted small">({displayUid})</span>
                  </Offcanvas.Title>
                </Offcanvas.Header>
                <Offcanvas.Body className="d-flex flex-column gap-3">
                  <div>
                    <h3 className="h6 mb-2">وضعیت در سوالات این تکلیف ({userSignals.length})</h3>
                    {userSignals.length === 0 ? (
                      <div className="text-muted small">سیگنالی برای این دانشجو ثبت نشده است.</div>
                    ) : (
                      <div className="d-flex flex-column gap-2">
                        {userSignals.map((sig) => {
                          const reviewMeta = SIGNAL_REVIEW_LABELS[sig.review_status];
                          const summary = buildRowSummary(sig);
                          const hasRef =
                            questionHasReference.has(sig.question_id) ||
                            sig.solution_similarity >= 50 ||
                            sig.ai_canary_similarity >= 50;
                          const kudosEntry = sig.submission_id
                            ? awardedKudosMap.get(sig.submission_id)
                            : undefined;
                          return (
                            <div key={sig.id} className="border rounded p-2 bg-body-tertiary">
                              <div className="d-flex justify-content-between align-items-center mb-1">
                                <div>
                                  <code className="fw-semibold">{sig.qid}</code>{' '}
                                  <RiskBadge score={sig.risk_score} />
                                  {(sig.submission_score ?? 0) >= 0.9999 && (
                                    <>
                                      {' '}
                                      {sig.craft_verified ? (
                                        <Badge bg="success-subtle" text="success">
                                          تأیید VS Code
                                        </Badge>
                                      ) : (
                                        <Badge
                                          bg={
                                            sig.craft_ineligible_reason === 'syllabus_violation'
                                              ? 'warning'
                                              : 'secondary'
                                          }
                                          text={
                                            sig.craft_ineligible_reason === 'syllabus_violation'
                                              ? 'dark'
                                              : undefined
                                          }
                                        >
                                          {formatCraftReasonForStaff(sig.craft_ineligible_reason)}
                                        </Badge>
                                      )}
                                    </>
                                  )}
                                </div>
                                <Badge
                                  bg={reviewMeta.bg}
                                  text={
                                    reviewMeta.bg === 'warning' || reviewMeta.bg === 'info'
                                      ? 'dark'
                                      : undefined
                                  }
                                >
                                  {reviewMeta.label}
                                </Badge>
                              </div>
                              <div className="small fw-semibold mb-1">{summary.headlineFa}</div>
                              <div className="small text-muted mb-2">
                                تایپ: {sig.total_typed_chars} | Paste: {sig.total_pasted_chars} |
                                جهش سرور: +{summary.telemetrySummary.prePassNovelJump} | اسنپ‌شات:{' '}
                                {sig.snapshot_count}
                              </div>
                              <div className="d-flex flex-wrap gap-1">
                                <Button
                                  size="sm"
                                  variant="primary"
                                  onClick={() => openSignalReview(sig)}
                                >
                                  {canEdit ? 'پرونده و تصمیم' : 'جزئیات'}
                                </Button>
                                {sig.workspace_id && (
                                  <Button
                                    size="sm"
                                    variant="outline-primary"
                                    onClick={() =>
                                      void openWorkspaceReplay(
                                        sig.workspace_id!,
                                        `${displayName} — ${sig.qid}`,
                                        sig,
                                      )
                                    }
                                  >
                                    بازپخش
                                  </Button>
                                )}
                                {summary.topPeer && (
                                  <Button
                                    size="sm"
                                    variant="outline-danger"
                                    onClick={() => void openPairDiff(summary.topPeer!.pairId)}
                                  >
                                    مقایسه با {summary.topPeer.peerName} (
                                    {summary.topPeer.astSimilarity}٪)
                                  </Button>
                                )}
                                {sig.submission_id && (
                                  <Button
                                    size="sm"
                                    variant="outline-secondary"
                                    onClick={() =>
                                      void openOralDefense(sig.submission_id!, sig.user_id)
                                    }
                                  >
                                    دفاع شفاهی
                                  </Button>
                                )}
                                {sig.submission_id && hasRef && (
                                  <Button
                                    size="sm"
                                    variant="outline-secondary"
                                    onClick={() => void openReferenceDiff(sig.submission_id!)}
                                  >
                                    مرجع/AI
                                  </Button>
                                )}
                                {canEdit &&
                                  sig.submission_id &&
                                  (kudosEntry ? (
                                    <>
                                      <Button
                                        size="sm"
                                        variant="outline-secondary"
                                        disabled={awardingKudosId === sig.submission_id}
                                        onClick={() =>
                                          openKudosModal(
                                            {
                                              submissionId: sig.submission_id!,
                                              studentName: displayName,
                                              qid: sig.qid,
                                            },
                                            kudosEntry,
                                          )
                                        }
                                      >
                                        ویرایش تحسین
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline-danger"
                                        disabled={awardingKudosId === sig.submission_id}
                                        onClick={() => void handleRevokeKudos(sig.submission_id!)}
                                      >
                                        لغو تحسین
                                      </Button>
                                    </>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="outline-success"
                                      disabled={awardingKudosId === sig.submission_id}
                                      onClick={() =>
                                        openKudosModal({
                                          submissionId: sig.submission_id!,
                                          studentName: displayName,
                                          qid: sig.qid,
                                        })
                                      }
                                    >
                                      تحسین کد اصیل
                                    </Button>
                                  ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="h6 mb-2">تاریخچه تغییرات و ممیزی ({userAuditLogs.length})</h3>
                    {userAuditLogs.length === 0 ? (
                      <div className="text-muted small">
                        هنوز تغییر وضعیت دستی برای این دانشجو ثبت نشده است.
                      </div>
                    ) : (
                      <div className="d-flex flex-column gap-2">
                        {userAuditLogs.map((log) => (
                          <div key={log.id} className="border rounded p-2 small">
                            <div className="d-flex justify-content-between text-muted mb-1">
                              <span>
                                {log.entity_type === 'pair' ? 'جفت مشابه' : 'سیگنال فردی'} —{' '}
                                <strong>{log.changed_by_name}</strong>
                              </span>
                              <span>{new Date(log.created_at).toLocaleString('fa-IR')}</span>
                            </div>
                            <div>
                              <Badge bg="secondary">{log.previous_status ?? '—'}</Badge> ←{' '}
                              <Badge bg="primary">{log.new_status}</Badge>
                            </div>
                            {log.new_notes && (
                              <div className="text-muted mt-1">{log.new_notes}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Offcanvas.Body>
              </>
            );
          })}
      </Offcanvas>

      {/* TA Kudos Modal */}
      <Modal show={kudosModalTarget !== null} centered onHide={() => setKudosModalTarget(null)}>
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5">
            {kudosModalTarget?.isEdit ? 'ویرایش تحسین TA' : 'ثبت تحسین TA'}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {kudosModalTarget && (
            <>
              <div className="mb-3 small text-muted">
                دانشجو: <strong className="text-body">{kudosModalTarget.studentName}</strong> — سوال{' '}
                <code>{kudosModalTarget.qid}</code>
              </div>

              <Form.Group className="mb-3" controlId="integrity-kudos-type">
                <Form.Label className="fw-semibold">دسته‌بندی تحسین</Form.Label>
                <Form.Select
                  size="sm"
                  value={kudosModalType}
                  onChange={(e) =>
                    setKudosModalType(e.target.value as 'clean_code' | 'creative_solution')
                  }
                >
                  <option value="clean_code">کد تمیز و خوانا</option>
                  <option value="creative_solution">راه‌حل خلاقانه</option>
                </Form.Select>
              </Form.Group>

              <div className="mb-2">
                <div className="small text-muted mb-1">دلایل آماده (کلیک برای افزودن):</div>
                <div className="d-flex flex-wrap gap-1">
                  {[
                    'نام‌گذاری واضح متغیرها و خوانایی بالا',
                    'ساختار منظم بدون شرط‌های اضافی',
                    'مدیریت دقیق حالت‌های مرزی',
                    'راه‌حل کوتاه و خلاقانه',
                  ].map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant="outline-secondary"
                      className="py-0 px-2"
                      onClick={() =>
                        setKudosModalNote((prev) =>
                          prev.trim() ? `${prev.trim()}؛ ${preset}` : preset,
                        )
                      }
                    >
                      + {preset}
                    </Button>
                  ))}
                </div>
              </div>

              <Form.Group className="mb-3" controlId="integrity-kudos-note">
                <Form.Label className="fw-semibold">
                  دلیل دقیق تحسین <span className="text-danger">*</span>
                </Form.Label>
                <Form.Control
                  as="textarea"
                  rows={3}
                  maxLength={300}
                  value={kudosModalNote}
                  placeholder="دقیقاً بنویسید به چه دلیل این کد را تحسین می‌کنید..."
                  onChange={(e) => {
                    setKudosModalNote(e.target.value);
                    if (kudosModalError) setKudosModalError(null);
                  }}
                />
                <div className="d-flex justify-content-between small text-muted mt-1">
                  <span>نام شما و این دلیل برای دانشجو نمایش داده می‌شود.</span>
                  <span>{kudosModalNote.length} / ۳۰۰</span>
                </div>
              </Form.Group>

              <Alert variant="info" className="small py-2 mb-0">
                کد دانشجو تا پیش از پایان مهلت تکلیف به هیچ دانشجویی نمایش داده نخواهد شد.
              </Alert>

              {kudosModalError && (
                <Alert variant="danger" className="small py-2 mt-2 mb-0">
                  {kudosModalError}
                </Alert>
              )}
            </>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" size="sm" onClick={() => setKudosModalTarget(null)}>
            انصراف
          </Button>
          <Button
            variant="success"
            size="sm"
            disabled={
              !kudosModalTarget ||
              kudosModalNote.trim().length < 3 ||
              awardingKudosId === kudosModalTarget.submissionId
            }
            onClick={() => {
              if (!kudosModalTarget) return;
              void handleAwardKudos(kudosModalTarget.submissionId, kudosModalType, kudosModalNote);
            }}
          >
            {awardingKudosId === kudosModalTarget?.submissionId ? 'در حال ثبت...' : 'ثبت تحسین'}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}

InstructorAssessmentIntegrity.displayName = 'InstructorAssessmentIntegrity';
