import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Tab, Tabs } from 'react-bootstrap';

import { run } from '@prairielearn/run';

import type {
  ErrorHeatmapRow,
  PatientZeroInfo,
  RepeatPairRow,
  SimilarityPairRow,
  StrategyCluster,
  StrugglingStudentRow,
  StudentSignalRow,
  SubmissionHourTimelineRow,
  TestCaseBreakdownRow,
  WhitelistedPairRow,
} from '../../lib/assessment-integrity.js';
import { computeLineDiff } from '../../lib/integrity/line-diff.js';

const LARGE_JUMP_CHARS = 80;

interface ReferenceDiffResponse {
  submission_id: string;
  qid: string;
  question_title: string | null;
  user_id: string;
  uid: string;
  user_name: string | null;
  file_name: string;
  student_code: string;
  references: {
    label: string;
    kind: 'solution' | 'ai_canary';
    file_name: string;
    code: string;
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
      char_count: number;
      char_delta: number;
      trigger_source: string;
      created_at: string;
    }[];
    paste_events: {
      pasted_chars: number;
      created_at: string;
    }[];
  }[];
}

interface OralDefenseResponse {
  submission_id: string;
  qid: string;
  uid: string;
  user_name: string | null;
  questions: {
    line: number;
    snippet?: string;
    question: string;
  }[];
}

interface WatermarkUser {
  id: string;
  uid: string;
  name: string | null;
}

interface LatestRunInfo {
  id: string;
  threshold_pct: number;
  summary_json: Record<string, unknown>;
  created_at: string;
}

interface PairDiffResponse {
  id: string;
  user_id_a: string;
  user_id_b: string;
  ast_similarity: number;
  containment: number;
  matched_lines: { a: number[]; b: number[] };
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
      {score} / 100
    </Badge>
  );
}

function CodeLinesView({
  code,
  highlightedLines,
  prevCode,
}: {
  code: string;
  highlightedLines: number[];
  prevCode?: string;
}) {
  if (prevCode != null) {
    const diffLines = computeLineDiff(prevCode, code);
    return (
      <pre
        dir="ltr"
        className="border rounded p-2 mb-0 bg-body-tertiary font-monospace small overflow-auto"
        style={{ maxHeight: '420px', textAlign: 'left' }}
      >
        {diffLines.map((d) => {
          const bgColor =
            d.kind === 'added'
              ? 'rgba(25, 135, 84, 0.22)'
              : d.kind === 'removed'
                ? 'rgba(220, 53, 69, 0.2)'
                : undefined;
          const prefix = d.kind === 'added' ? '+' : d.kind === 'removed' ? '-' : ' ';
          const lineLabel = d.newLineNo ?? d.oldLineNo ?? '';
          const rowKey = `${d.kind}-${d.oldLineNo ?? 'x'}-${d.newLineNo ?? 'x'}`;
          return (
            <div
              key={rowKey}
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
                      : 'text-muted me-1 user-select-none'
                }
              >
                {prefix}
              </span>
              <span>{d.text || ' '}</span>
            </div>
          );
        })}
      </pre>
    );
  }

  const highlightSet = new Set(highlightedLines);
  const lines = code.split(/\r\n|\r|\n/);

  return (
    <pre
      dir="ltr"
      className="border rounded p-2 mb-0 bg-body-tertiary font-monospace small overflow-auto"
      style={{ maxHeight: '420px', textAlign: 'left' }}
    >
      {lines.map((line, idx) => {
        const lineNo = idx + 1;
        const isMatched = highlightSet.has(lineNo);
        const bgColor = isMatched ? 'rgba(255, 193, 7, 0.28)' : undefined;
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
  activeIndex,
  scaleMode,
  onToggleScale,
  onSelect,
}: {
  snapshots: ReplayResponse['snapshots'];
  pasteEvents: ReplayResponse['telemetry'];
  activeIndex: number;
  scaleMode: 'step' | 'time';
  onToggleScale: (next: 'step' | 'time') => void;
  onSelect: (index: number) => void;
}) {
  if (snapshots.length === 0) return null;
  const width = 640;
  const height = 92;
  const padX = 16;
  const padY = 14;
  const maxChars = Math.max(1, ...snapshots.map((s) => s.char_count));

  const times = snapshots.map((s) => new Date(s.created_at).getTime());
  const minT = Math.min(...times);
  const maxT = Math.max(...times);
  const spanT = Math.max(1000, maxT - minT);

  const points = snapshots.map((s, idx) => {
    const x =
      snapshots.length === 1
        ? width / 2
        : scaleMode === 'time'
          ? padX + ((times[idx] - minT) / spanT) * (width - padX * 2)
          : padX + (idx / (snapshots.length - 1)) * (width - padX * 2);
    const y = height - padY - (s.char_count / maxChars) * (height - padY * 2);
    return { x, y, snap: s, idx };
  });

  const polyline = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  const pasteMarkers = pasteEvents
    .filter((t) => t.event_type === 'paste')
    .map((t) => {
      const ts = new Date(t.created_at).getTime();
      let x = width / 2;
      if (snapshots.length > 1) {
        if (scaleMode === 'time') {
          const clamped = Math.min(maxT, Math.max(minT, ts));
          x = padX + ((clamped - minT) / spanT) * (width - padX * 2);
        } else {
          let nearestIdx = 0;
          let bestDist = Math.abs(times[0] - ts);
          for (let i = 1; i < times.length; i += 1) {
            const dist = Math.abs(times[i] - ts);
            if (dist < bestDist) {
              bestDist = dist;
              nearestIdx = i;
            }
          }
          x = points[nearestIdx].x;
        }
      }
      return { id: t.id, x, chars: t.pasted_chars, createdAt: t.created_at };
    });

  return (
    <div className="border rounded p-2 mb-2 bg-body-tertiary">
      <div className="d-flex flex-wrap justify-content-between align-items-center small text-muted mb-1 gap-2">
        <span>نمودار «نبض کدنویسی» (کلیک برای پرش به فریم)</span>
        <div className="d-flex flex-wrap align-items-center gap-2">
          <span>
            <span className="text-danger">●</span> جهش ≥ {LARGE_JUMP_CHARS}
          </span>
          <span>
            <span className="text-danger">▲</span> Paste
          </span>
          <span>
            <span className="text-success">●</span> ارسال (Submit)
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
        style={{ height: '92px', display: 'block' }}
        role="img"
        aria-label="نمودار رشد کد در طول زمان"
      >
        <polyline fill="none" stroke="#0d6efd" strokeWidth="2" points={polyline} />
        {pasteMarkers.map((pm) => (
          <polygon
            key={`pm-${pm.id}`}
            points={`${pm.x},${height - 3} ${pm.x - 4},${height - 10} ${pm.x + 4},${height - 10}`}
            fill="#dc3545"
          >
            <title>
              رویداد Paste: {pm.chars} کاراکتر ({new Date(pm.createdAt).toLocaleTimeString('fa-IR')}
              )
            </title>
          </polygon>
        ))}
        {points.map((p) => {
          const isJump =
            p.idx > 0 &&
            p.snap.trigger_source !== 'initial' &&
            p.snap.char_delta >= LARGE_JUMP_CHARS;
          const isSubmit = p.snap.is_submit || p.snap.trigger_source === 'submit';
          const fill = isJump ? '#dc3545' : isSubmit ? '#198754' : '#0d6efd';
          const isActive = p.idx === activeIndex;
          return (
            <circle
              key={p.snap.id}
              cx={p.x}
              cy={p.y}
              r={isActive ? 6 : isJump || isSubmit ? 4.5 : 3}
              fill={fill}
              stroke={isActive ? '#212529' : '#ffffff'}
              strokeWidth={isActive ? 2 : 1}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelect(p.idx)}
            >
              <title>
                فریم {p.idx + 1}: {p.snap.char_count} کاراکتر (تغییر{' '}
                {p.snap.char_delta >= 0 ? `+${p.snap.char_delta}` : p.snap.char_delta}) —{' '}
                {new Date(p.snap.created_at).toLocaleTimeString('fa-IR')}
              </title>
            </circle>
          );
        })}
      </svg>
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
  const height = 150;
  const padX = 24;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxVal = Math.max(1, ...rows.map((r) => r.total_submissions));
  const barStep = plotW / rows.length;
  const barW = Math.max(4, Math.min(24, barStep * 0.72));

  return (
    <div>
      <div className="d-flex justify-content-between align-items-center small text-muted mb-2">
        <span>توزیع ساعتی ارسال‌های کلاس (کل ارسال‌ها در برابر ارسال‌های موفق)</span>
        <span className="d-flex gap-3">
          <span>
            <span className="text-primary">■</span> کل ارسال‌ها
          </span>
          <span>
            <span className="text-success">■</span> ارسال موفق (نمره کامل)
          </span>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100"
        style={{ height: '150px', display: 'block' }}
        role="img"
        aria-label="نمودار ساعتی ارسال‌های تکلیف"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="#dee2e6"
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
                  fill="#6c757d"
                >
                  {label}
                </text>
              )}
            </g>
          );
        })}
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

function computeAuthenticityAxes(sig: StudentSignalRow): { label: string; score: number }[] {
  const backspaces = Number(sig.process_metrics_json.total_backspaces ?? 0);
  const linearPenalty =
    sig.total_typed_chars >= 150 && backspaces / Math.max(1, sig.total_typed_chars) < 0.02 ? 35 : 0;
  const incremental = Math.max(
    0,
    Math.min(100, (sig.snapshot_count >= 3 ? 95 : sig.snapshot_count * 30 + 15) - linearPenalty),
  );
  const debugCycle = Math.max(
    0,
    Math.min(
      100,
      (sig.terminal_runs >= 2 ? 95 : sig.terminal_runs === 1 ? 65 : 35) -
        sig.terminal_suspicious_cmds * 35,
    ),
  );
  const telemetryAlign = Math.max(
    0,
    Math.min(
      100,
      100 -
        Math.min(60, Math.round(sig.total_pasted_chars / 5)) -
        Math.min(50, Math.round(sig.unexplained_chars / 6)),
    ),
  );
  const independence = Math.max(
    0,
    Math.min(
      100,
      100 -
        Math.round(Math.max(sig.max_similarity, sig.ai_canary_similarity) * 0.7) -
        sig.ai_signals_json.length * 10 -
        (sig.foreign_watermark_uids.length > 0 ? 50 : 0),
    ),
  );
  return [
    { label: 'تدریجی بودن نگارش', score: incremental },
    { label: 'آزمایش و دیباگ', score: debugCycle },
    { label: 'تطابق تله‌متری', score: telemetryAlign },
    { label: 'استقلال از کلاس و AI', score: independence },
  ];
}

function CollusionNetworkGraph({
  pairs,
  patientZeroByCluster,
  baseUrl,
  formatName,
  onSelectPair,
  onOpenTimeline,
}: {
  pairs: SimilarityPairRow[];
  patientZeroByCluster: Record<string, PatientZeroInfo>;
  baseUrl: string;
  formatName: (userId: string, name: string | null, uid: string) => string;
  onSelectPair: (pairId: string) => void;
  onOpenTimeline: (questionId: string, clusterId: number) => void;
}) {
  const clusters = run(() => {
    const map = new Map<
      string,
      { questionId: string; qid: string; clusterId: number; pairs: SimilarityPairRow[] }
    >();
    for (const p of pairs) {
      if (p.cluster_id == null) continue;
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
    return [...map.values()].slice(0, 6);
  });

  if (clusters.length === 0) return null;

  return (
    <div className="card mb-3">
      <div className="card-header d-flex justify-content-between align-items-center">
        <span className="fw-semibold">
          <i className="bi bi-share me-1" aria-hidden="true" />
          گراف تعاملی شبکه خوشه‌های تشابه (کلیک روی یال برای مقایسه کد)
        </span>
        <span className="small text-muted">
          <span className="text-primary">◉</span> منبع احتمالی &nbsp;|&nbsp;
          <span className="text-danger">━</span> تشابه ≥ ۹۰٪ &nbsp;|&nbsp;
          <span className="text-warning">━</span> ۷۵–۸۹٪
        </span>
      </div>
      <div className="card-body">
        <div className="row g-3">
          {clusters.map((cl) => {
            const cKey = `${cl.questionId}:${cl.clusterId}`;
            const pz = Object.hasOwn(patientZeroByCluster, cKey)
              ? patientZeroByCluster[cKey]
              : undefined;
            const nodeMap = new Map<string, { userId: string; label: string }>();
            for (const p of cl.pairs) {
              if (!nodeMap.has(p.user_id_a)) {
                nodeMap.set(p.user_id_a, {
                  userId: p.user_id_a,
                  label: formatName(p.user_id_a, p.name_a, p.uid_a),
                });
              }
              if (!nodeMap.has(p.user_id_b)) {
                nodeMap.set(p.user_id_b, {
                  userId: p.user_id_b,
                  label: formatName(p.user_id_b, p.name_b, p.uid_b),
                });
              }
            }
            const nodes = [...nodeMap.values()];
            const cx = 170;
            const cy = 100;
            const radius = nodes.length <= 2 ? 75 : Math.min(76, 48 + nodes.length * 5);
            const posByUser = new Map<string, { x: number; y: number }>();
            nodes.forEach((n, i) => {
              const angle = (2 * Math.PI * i) / nodes.length - Math.PI / 2;
              posByUser.set(n.userId, {
                x: cx + radius * Math.cos(angle),
                y: cy + radius * Math.sin(angle),
              });
            });

            return (
              <div key={cKey} className="col-md-6 col-xl-4">
                <div className="border rounded p-2 h-100 bg-body-tertiary">
                  <div className="d-flex justify-content-between align-items-center mb-1 gap-1 flex-wrap">
                    <span className="small fw-semibold">
                      <Badge bg="dark" className="me-1">
                        خوشه {cl.clusterId}
                      </Badge>
                      <code>{cl.qid}</code> ({nodes.length} نفر)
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
                        href={`${baseUrl}/cluster/${cl.questionId}/${cl.clusterId}/report`}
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
                    viewBox="0 0 340 200"
                    className="w-100"
                    style={{ height: '190px', display: 'block' }}
                    role="img"
                    aria-label={`گراف خوشه ${cl.clusterId}`}
                  >
                    {cl.pairs.map((p) => {
                      const pA = posByUser.get(p.user_id_a);
                      const pB = posByUser.get(p.user_id_b);
                      if (!pA || !pB) return null;
                      const stroke =
                        p.review_status === 'cleared'
                          ? '#adb5bd'
                          : p.ast_similarity >= 90
                            ? '#dc3545'
                            : '#f59e0b';
                      const sw = p.ast_similarity >= 90 ? 3.5 : 2;
                      return (
                        <g
                          key={p.id}
                          style={{ cursor: 'pointer' }}
                          onClick={() => onSelectPair(p.id)}
                        >
                          <line
                            x1={pA.x}
                            y1={pA.y}
                            x2={pB.x}
                            y2={pB.y}
                            stroke={stroke}
                            strokeWidth={sw}
                            strokeDasharray={p.review_status === 'cleared' ? '4 3' : undefined}
                          >
                            <title>تشابه AST: {p.ast_similarity}٪ | کلیک برای مقایسه دوطرفه</title>
                          </line>
                          <text
                            x={(pA.x + pB.x) / 2}
                            y={(pA.y + pB.y) / 2 - 4}
                            textAnchor="middle"
                            fontSize="9"
                            fill="#495057"
                          >
                            {p.ast_similarity}٪
                          </text>
                        </g>
                      );
                    })}
                    {nodes.map((n) => {
                      const pt = posByUser.get(n.userId)!;
                      const isPz = pz?.user_id === n.userId;
                      const shortLabel = n.label.length > 14 ? `${n.label.slice(0, 13)}…` : n.label;
                      return (
                        <g key={n.userId}>
                          <circle
                            cx={pt.x}
                            cy={pt.y}
                            r={isPz ? 13 : 10}
                            fill={isPz ? '#0d6efd' : '#343a40'}
                            stroke={isPz ? '#9ec5fe' : '#ffffff'}
                            strokeWidth={isPz ? 3 : 1.5}
                          >
                            <title>
                              {n.label}
                              {isPz ? ` (منبع احتمالی: ${pz.reason})` : ''}
                            </title>
                          </circle>
                          <text
                            x={pt.x}
                            y={pt.y + 24}
                            textAnchor="middle"
                            fontSize="10"
                            fill="#212529"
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
  const allTimes: number[] = [];
  let maxChars = 100;
  for (const m of data.members) {
    allTimes.push(new Date(m.submitted_at).getTime());
    for (const s of m.snapshots) {
      allTimes.push(new Date(s.created_at).getTime());
      if (s.char_count > maxChars) maxChars = s.char_count;
    }
    for (const pe of m.paste_events) {
      allTimes.push(new Date(pe.created_at).getTime());
    }
  }
  const minT = Math.min(...allTimes);
  const maxT = Math.max(...allTimes);
  const spanT = Math.max(60_000, maxT - minT);

  const width = 760;
  const height = 220;
  const padX = 36;
  const padTop = 18;
  const padBottom = 32;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  const toX = (ts: number) => padX + ((ts - minT) / spanT) * plotW;
  const toY = (chars: number) => padTop + plotH - (chars / maxChars) * plotH;

  return (
    <div>
      <div className="d-flex flex-wrap gap-3 mb-2 small">
        {data.members.map((m, i) => (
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
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100 border rounded bg-body-tertiary"
        style={{ height: '220px', display: 'block' }}
        role="img"
        aria-label="تایم‌لاین مشترک اعضای خوشه"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="#dee2e6"
        />
        {data.members.map((m, i) => {
          const color = CLUSTER_COLORS[i % CLUSTER_COLORS.length];
          const pts = m.snapshots.map((s) => ({
            x: toX(new Date(s.created_at).getTime()),
            y: toY(s.char_count),
            s,
          }));
          const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
          const subX = toX(new Date(m.submitted_at).getTime());
          return (
            <g key={m.user_id}>
              {pts.length >= 2 && (
                <polyline fill="none" stroke={color} strokeWidth="2.2" points={poly} />
              )}
              {pts.map((p) => (
                <circle
                  key={`${m.user_id}-${p.s.created_at}`}
                  cx={p.x}
                  cy={p.y}
                  r={p.s.char_delta >= 80 ? 5 : 3}
                  fill={p.s.char_delta >= 80 ? '#dc3545' : color}
                  stroke="#ffffff"
                  strokeWidth="1"
                >
                  <title>
                    {formatName(m.user_id, m.name, m.uid)} — {p.s.char_count} کاراکتر (تغییر{' '}
                    {p.s.char_delta >= 0 ? `+${p.s.char_delta}` : p.s.char_delta}) در{' '}
                    {new Date(p.s.created_at).toLocaleString('fa-IR')}
                  </title>
                </circle>
              ))}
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
            </g>
          );
        })}
        <text x={padX} y={height - 10} fontSize="10" fill="#6c757d">
          {new Date(minT).toLocaleString('fa-IR', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </text>
        <text x={width - padX} y={height - 10} textAnchor="end" fontSize="10" fill="#6c757d">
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
  latestRun,
  studentSignals,
  similarityPairs: initialPairs,
  patientZeroByCluster,
  errorHeatmap,
  testCaseBreakdown,
  strugglingStudents,
  repeatPairs,
  hourTimeline,
  whitelistedPairs: initialWhitelistedPairs,
}: {
  assessmentId: string;
  assessmentTitle: string;
  baseUrl: string;
  csrfToken: string;
  canEdit: boolean;
  isBaseline: boolean;
  latestRun: LatestRunInfo | null;
  studentSignals: StudentSignalRow[];
  similarityPairs: SimilarityPairRow[];
  patientZeroByCluster: Record<string, PatientZeroInfo>;
  errorHeatmap: ErrorHeatmapRow[];
  testCaseBreakdown: TestCaseBreakdownRow[];
  strugglingStudents: StrugglingStudentRow[];
  repeatPairs: RepeatPairRow[];
  hourTimeline: SubmissionHourTimelineRow[];
  whitelistedPairs: WhitelistedPairRow[];
}) {
  const [pairs, setPairs] = useState<SimilarityPairRow[]>(initialPairs);
  const [whitelistedKeys, setWhitelistedKeys] = useState<string[]>(() =>
    initialWhitelistedPairs.map((w) => canonicalPairKey(w.user_id_a, w.user_id_b)),
  );
  const [whitelistSaving, setWhitelistSaving] = useState(false);
  const [blindMode, setBlindMode] = useState(false);
  const [isBaseline, setIsBaseline] = useState(initialIsBaseline);
  const [savingBaseline, setSavingBaseline] = useState(false);
  const [questionFilter, setQuestionFilter] = useState<string>('all');
  const [minRiskFilter, setMinRiskFilter] = useState<number>(0);
  const [reviewFilter, setReviewFilter] = useState<string>('all');
  const [thresholdPct, setThresholdPct] = useState<number>(latestRun?.threshold_pct ?? 75);
  const [maxDfPct, setMaxDfPct] = useState<number>(() => {
    const ratio = Number(latestRun?.summary_json.max_df_ratio ?? 0.45);
    return Number.isFinite(ratio) ? Math.round(ratio * 100) : 45;
  });

  // Deterministic anonymization map for Blind Review Mode
  const anonIndexByUserId = run(() => {
    const map = new Map<string, number>();
    const add = (id: string) => {
      if (!map.has(id)) map.set(id, map.size + 1);
    };
    for (const s of studentSignals) add(s.user_id);
    for (const p of pairs) {
      add(p.user_id_a);
      add(p.user_id_b);
    }
    for (const s of strugglingStudents) add(s.user_id);
    for (const rp of repeatPairs) {
      add(rp.user_id_a);
      add(rp.user_id_b);
    }
    return map;
  });

  const formatStudentName = (userId: string, name: string | null, uid: string): string => {
    if (!blindMode) return name ?? uid;
    const idx = anonIndexByUserId.get(userId);
    return idx != null ? `دانشجوی #${idx}` : 'دانشجوی ناشناس';
  };

  const formatStudentUid = (userId: string, uid: string): string => {
    if (!blindMode) return uid;
    const idx = anonIndexByUserId.get(userId);
    return idx != null ? `ANON-${idx}` : 'ANON';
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
  const [replaySignal, setReplaySignal] = useState<StudentSignalRow | null>(null);
  const [replayData, setReplayData] = useState<ReplayResponse | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [replayFile, setReplayFile] = useState<string>('');
  const [replayIndex, setReplayIndex] = useState(0);
  const [replaySpeedMs, setReplaySpeedMs] = useState(900);
  const [replayScaleMode, setReplayScaleMode] = useState<'step' | 'time'>('step');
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
    if (!activeReplayFile) return replayData.snapshots;
    return replayData.snapshots.filter((s) => s.file_name === activeReplayFile);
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

  // Clean Code Kudos state
  const [awardedKudosIds, setAwardedKudosIds] = useState<string[]>([]);
  const [awardingKudosId, setAwardingKudosId] = useState<string | null>(null);

  // Watermark Decoder state
  const [watermarkText, setWatermarkText] = useState('');
  const [watermarkUsers, setWatermarkUsers] = useState<WatermarkUser[] | null>(null);
  const [watermarkLoading, setWatermarkLoading] = useState(false);
  const [watermarkError, setWatermarkError] = useState<string | null>(null);

  // Advance code replay frame automatically while playing.
  useEffect(() => {
    if (!isPlaying || replayFileSnapshots.length <= 1) return;
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        if (prev + 1 >= replayFileSnapshots.length) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, replaySpeedMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, replayFileSnapshots.length, replaySpeedMs]);

  // Keyboard shortcuts (ArrowLeft, ArrowRight, Space) while the Code Replay modal is open.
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
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [replayData, replayFileSnapshots.length]);

  const uniqueQuestions = run(() => {
    const map = new Map<string, string>();
    for (const row of studentSignals) map.set(row.question_id, row.qid);
    for (const row of pairs) map.set(row.question_id, row.qid);
    for (const row of errorHeatmap) map.set(row.question_id, row.qid);
    return [...map.entries()];
  });

  const filteredSignals = studentSignals.filter(
    (s) =>
      (questionFilter === 'all' || s.question_id === questionFilter) &&
      s.risk_score >= minRiskFilter,
  );

  const filteredPairs = pairs.filter(
    (p) =>
      (questionFilter === 'all' || p.question_id === questionFilter) &&
      (reviewFilter === 'all' || p.review_status === reviewFilter),
  );

  const openPairDiff = async (pairId: string) => {
    setDiffLoading(true);
    setDiffError(null);
    setDiffData(null);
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
  ) => {
    setReplayTitle(label);
    setReplaySignal(signal);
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

  const openReferenceDiff = async (submissionId: string) => {
    setRefDiffLoading(true);
    setRefDiffError(null);
    setRefDiffData(null);
    setSelectedRefIdx(0);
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

  const toggleWhitelistPair = async (userIdA: string, userIdB: string) => {
    const key = canonicalPairKey(userIdA, userIdB);
    const isCurrentlyWhitelisted = whitelistedKeys.includes(key);
    setWhitelistSaving(true);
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
          reason: reviewerNotes || 'همکاری مجاز (تأیید استاد)',
        }),
      });
      if (res.ok) {
        setWhitelistedKeys((prev) =>
          isCurrentlyWhitelisted ? prev.filter((k) => k !== key) : [...prev, key],
        );
      }
    } finally {
      setWhitelistSaving(false);
    }
  };

  const openOralDefense = async (submissionId: string) => {
    setOralLoading(true);
    setOralError(null);
    setOralData(null);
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

  const handleAwardKudos = async (submissionId: string) => {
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
          note: 'کدنویسی اصیل و تمیز',
        }),
      });
      if (res.ok) {
        setAwardedKudosIds((prev) =>
          prev.includes(submissionId) ? prev : [...prev, submissionId],
        );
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

  const highRiskCount = Number(latestRun?.summary_json.high_risk_count ?? 0);
  const mediumRiskCount = Number(latestRun?.summary_json.medium_risk_count ?? 0);
  const flaggedPairsCount = Number(latestRun?.summary_json.flagged_pairs ?? pairs.length);
  const totalAnalyzed = Number(latestRun?.summary_json.total_submissions ?? studentSignals.length);
  const droppedCommonFps = Number(latestRun?.summary_json.dropped_common_fps ?? 0);
  const skippedShortSubs = Number(latestRun?.summary_json.skipped_short_submissions ?? 0);
  const carriedOverReviews = Number(latestRun?.summary_json.carried_over_reviews ?? 0);

  return (
    <div dir="rtl">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-4">
        <div>
          <h1 className="h4 mb-1">یکپارچگی، ضدتقلب و تحلیل تکلیف</h1>
          <div className="text-muted small">
            {assessmentTitle}
            {latestRun && (
              <>
                {' '}
                — آخرین تحلیل: {new Date(latestRun.created_at).toLocaleString('fa-IR')} (آستانه
                تشابه: {latestRun.threshold_pct}٪)
              </>
            )}
          </div>
        </div>

        <form method="POST" className="d-flex flex-wrap align-items-center gap-2">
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
          <Button type="submit" variant="primary" size="sm">
            <i className="bi bi-shield-check me-1" aria-hidden="true" />
            اجرای تحلیل جدید
          </Button>
        </form>
      </div>

      {/* Summary Cards */}
      <div className="row g-3 mb-4">
        <div className="col-6 col-md-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body">
              <div className="text-muted small">ارسال‌های کد بررسی‌شده</div>
              <div className="fs-3 fw-bold">{totalAnalyzed}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-danger border-opacity-50 shadow-sm h-100">
            <div className="card-body">
              <div className="text-danger small">ریسک بالا (≥ ۶۵)</div>
              <div className="fs-3 fw-bold text-danger">{highRiskCount}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-warning border-opacity-50 shadow-sm h-100">
            <div className="card-body">
              <div className="text-warning-emphasis small">ریسک متوسط (۳۵ تا ۶۴)</div>
              <div className="fs-3 fw-bold text-warning-emphasis">{mediumRiskCount}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body">
              <div className="text-muted small">جفت‌های مشابه AST</div>
              <div className="fs-3 fw-bold">{flaggedPairsCount}</div>
            </div>
          </div>
        </div>
      </div>

      {latestRun && (droppedCommonFps > 0 || skippedShortSubs > 0 || carriedOverReviews > 0) && (
        <div className="d-flex flex-wrap gap-2 mb-3 small">
          {droppedCommonFps > 0 && (
            <Badge bg="light" text="dark" className="border fw-normal">
              <i className="bi bi-funnel me-1 text-primary" aria-hidden="true" />
              {droppedCommonFps} اثرانگشت مشترک کلاس فیلتر شد (MOSS IDF)
            </Badge>
          )}
          {skippedShortSubs > 0 && (
            <Badge bg="light" text="dark" className="border fw-normal">
              <i className="bi bi-scissors me-1 text-secondary" aria-hidden="true" />
              {skippedShortSubs} ارسال خیلی کوتاه از تشابه‌سنجی معاف شد
            </Badge>
          )}
          {carriedOverReviews > 0 && (
            <Badge bg="light" text="dark" className="border fw-normal">
              <i className="bi bi-bookmark-check me-1 text-success" aria-hidden="true" />
              وضعیت بررسی {carriedOverReviews} جفت از تحلیل قبلی حفظ شد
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
            label="حالت بررسی ناشناس (Blind Mode)"
            className="small mb-0"
            checked={blindMode}
            onChange={(e) => setBlindMode(e.target.checked)}
          />
          {canEdit && (
            <Button
              size="sm"
              variant={isBaseline ? 'success' : 'outline-secondary'}
              disabled={savingBaseline}
              title="تکالیف حضوری/کلاسی را به عنوان لنگر سبک واقعی دانشجو علامت‌گذاری کنید تا انحراف تکالیف منزل با آن سنجیده شود"
              onClick={() => void handleToggleBaseline()}
            >
              <i className="bi bi-geo-alt me-1" aria-hidden="true" />
              {isBaseline ? 'لنگر تمرین کلاسی فعال است ✓' : 'تنظیم به عنوان لنگر کلاسی (Baseline)'}
            </Button>
          )}
        </div>
        {latestRun && (
          <div className="d-flex flex-wrap gap-2">
            <a
              href={`${baseUrl}/export.csv?type=signals`}
              className="btn btn-sm btn-outline-secondary"
            >
              <i className="bi bi-file-earmark-spreadsheet me-1" aria-hidden="true" />
              خروجی CSV ریسک‌ها
            </a>
            <a
              href={`${baseUrl}/export.csv?type=pairs`}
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
            <div className="card-header d-flex justify-content-between align-items-center">
              <span className="fw-semibold">فهرست ریسک ترکیبی ارسال‌ها (Flag &amp; Verify)</span>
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
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجو</th>
                    <th>سوال</th>
                    <th>امتیاز ریسک</th>
                    <th>بیشترین تشابه</th>
                    <th>آمار Paste</th>
                    <th>اسنپ‌شات / ترمینال</th>
                    <th>زمان حل</th>
                    <th>دلایل پرچم‌گذاری</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSignals.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-muted py-4">
                        موردی مطابق فیلتر فعلی یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredSignals.map((sig) => (
                      <tr key={sig.id}>
                        <td>
                          <div className="fw-semibold">
                            {formatStudentName(sig.user_id, sig.user_name, sig.uid)}
                          </div>
                          <div className="text-muted small">
                            {formatStudentUid(sig.user_id, sig.uid)}
                          </div>
                        </td>
                        <td>
                          <code>{sig.qid}</code>
                        </td>
                        <td>
                          <RiskBadge score={sig.risk_score} />
                        </td>
                        <td>{sig.max_similarity > 0 ? `${sig.max_similarity}٪` : '—'}</td>
                        <td>
                          {sig.total_pasted_chars > 0 ? (
                            <div className="text-danger small">
                              بیشینه {sig.max_single_paste_chars} / کل {sig.total_pasted_chars}
                            </div>
                          ) : (
                            <span className="text-muted small">۰</span>
                          )}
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
                        </td>
                        <td className="small">
                          <span>
                            {sig.snapshot_count} / {sig.terminal_runs}
                          </span>
                          {sig.terminal_suspicious_cmds > 0 && (
                            <div className="mt-1">
                              <Badge
                                bg="danger"
                                title="اجرای دستورات شبکه/دانلود یا base64 در ترمینال"
                              >
                                <i className="bi bi-terminal-x me-1" aria-hidden="true" />
                                {sig.terminal_suspicious_cmds} مشکوک
                              </Badge>
                            </div>
                          )}
                        </td>
                        <td className="small">{formatDuration(sig.solve_seconds)}</td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {sig.foreign_watermark_uids.length > 0 && (
                              <Badge bg="danger">
                                <i className="bi bi-fingerprint me-1" aria-hidden="true" />
                                واترمارک فایل: {sig.foreign_watermark_uids.join(', ')}
                              </Badge>
                            )}
                            {sig.cross_term_match_json && (
                              <Badge
                                bg="danger"
                                title={`تطابق با ${sig.cross_term_match_json.course_instance_name} / ${sig.cross_term_match_json.assessment_tid} (${sig.cross_term_match_json.uid})`}
                              >
                                <i className="bi bi-clock-history me-1" aria-hidden="true" />
                                تشابه بین‌ترمی: {sig.cross_term_similarity}٪ (
                                {sig.cross_term_match_json.course_instance_name})
                              </Badge>
                            )}
                            {sig.reasons_json.length === 0 ? (
                              <span className="text-muted small">عادی</span>
                            ) : (
                              sig.reasons_json.map((r) => (
                                <Badge key={r} bg="light" text="dark" className="border">
                                  {r}
                                </Badge>
                              ))
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {sig.workspace_id && (
                              <Button
                                size="sm"
                                variant="outline-primary"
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
                            {sig.submission_id &&
                              (sig.solution_similarity >= 60 || sig.ai_canary_similarity >= 60) && (
                                <Button
                                  size="sm"
                                  variant="outline-danger"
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
                                onClick={() => void openOralDefense(sig.submission_id!)}
                              >
                                <i className="bi bi-chat-left-quote me-1" aria-hidden="true" />
                                دفاع شفاهی
                              </Button>
                            )}
                            {canEdit && sig.submission_id && sig.risk_score < 35 && (
                              <Button
                                size="sm"
                                variant={
                                  awardedKudosIds.includes(sig.submission_id)
                                    ? 'success'
                                    : 'outline-success'
                                }
                                disabled={
                                  awardingKudosId === sig.submission_id ||
                                  awardedKudosIds.includes(sig.submission_id)
                                }
                                onClick={() => void handleAwardKudos(sig.submission_id!)}
                              >
                                <i className="bi bi-award me-1" aria-hidden="true" />
                                {awardedKudosIds.includes(sig.submission_id) ? 'تشویق شد' : 'تشویق'}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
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
                    <strong>{rp.assessment_count} تکلیف</strong> (میانگین {rp.avg_similarity}٪:{' '}
                    {rp.assessment_tids.join(', ')})
                  </Badge>
                ))}
              </div>
            </Alert>
          )}

          <CollusionNetworkGraph
            pairs={filteredPairs}
            patientZeroByCluster={patientZeroByCluster}
            baseUrl={baseUrl}
            formatName={formatStudentName}
            onSelectPair={(pairId) => void openPairDiff(pairId)}
            onOpenTimeline={(qId, clId) => void openClusterTimeline(qId, clId)}
          />

          <div className="card">
            <div className="card-header d-flex justify-content-between align-items-center">
              <span className="fw-semibold">
                جفت‌های دارای تشابه ساختاری AST + تشخیص منبع احتمالی
              </span>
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
                      const isWhitelisted = whitelistedKeys.includes(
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
                            <div className="fw-semibold d-flex align-items-center gap-1">
                              <span>{formatStudentName(p.user_id_a, p.name_a, p.uid_a)}</span>
                              {pz?.user_id === p.user_id_a && (
                                <Badge bg="primary" title={pz.reason}>
                                  منبع احتمالی
                                </Badge>
                              )}
                            </div>
                            <div className="text-muted small">
                              {formatStudentUid(p.user_id_a, p.uid_a)}
                            </div>
                          </td>
                          <td>
                            <div className="fw-semibold d-flex align-items-center gap-1">
                              <span>{formatStudentName(p.user_id_b, p.name_b, p.uid_b)}</span>
                              {pz?.user_id === p.user_id_b && (
                                <Badge bg="primary" title={pz.reason}>
                                  منبع احتمالی
                                </Badge>
                              )}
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
                              {p.time_gap_seconds != null && p.time_gap_seconds <= 120 && (
                                <Badge bg="info" text="dark">
                                  فاصله ارسال {p.time_gap_seconds}ث
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="d-flex flex-wrap align-items-center gap-1">
                              <Badge bg={statusMeta.variant}>{statusMeta.label}</Badge>
                              {isWhitelisted && (
                                <Badge bg="info" text="dark">
                                  همکاری مجاز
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
                                    `${s.user_name ?? s.uid} — ${s.qid}`,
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
              <a
                href={`${baseUrl}/pair/${diffData.id}/report`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm btn-outline-dark"
              >
                <i className="bi bi-printer me-1" aria-hidden="true" />
                چاپ پرونده مستند (PDF)
              </a>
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
              <div className="row g-3 mb-3">
                <div className="col-md-6">
                  <div className="fw-semibold mb-1">
                    {formatStudentName(diffData.user_id_a, diffData.name_a, diffData.uid_a)} (
                    {formatStudentUid(diffData.user_id_a, diffData.uid_a)})
                  </div>
                  <div className="text-muted small mb-2">
                    فایل: <code>{diffData.file_name_a}</code> — ارسال:{' '}
                    {new Date(diffData.submitted_at_a).toLocaleString('fa-IR')}
                  </div>
                  <CodeLinesView
                    code={diffData.code_a}
                    highlightedLines={diffData.matched_lines.a}
                  />
                </div>
                <div className="col-md-6">
                  <div className="fw-semibold mb-1">
                    {formatStudentName(diffData.user_id_b, diffData.name_b, diffData.uid_b)} (
                    {formatStudentUid(diffData.user_id_b, diffData.uid_b)})
                  </div>
                  <div className="text-muted small mb-2">
                    فایل: <code>{diffData.file_name_b}</code> — ارسال:{' '}
                    {new Date(diffData.submitted_at_b).toLocaleString('fa-IR')}
                  </div>
                  <CodeLinesView
                    code={diffData.code_b}
                    highlightedLines={diffData.matched_lines.b}
                  />
                </div>
              </div>

              {canEdit && (
                <div className="border-top pt-3">
                  <div className="row g-2 align-items-end">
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
                    <div className="col-md-5">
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
                        {savingReview ? 'در حال ثبت...' : 'ذخیره'}
                      </Button>
                    </div>
                    <div className="col-md-2">
                      {run(() => {
                        const isWl = whitelistedKeys.includes(
                          canonicalPairKey(diffData.user_id_a, diffData.user_id_b),
                        );
                        return (
                          <Button
                            size="sm"
                            variant={isWl ? 'outline-danger' : 'outline-info'}
                            className="w-100"
                            disabled={whitelistSaving}
                            onClick={() =>
                              void toggleWhitelistPair(diffData.user_id_a, diffData.user_id_b)
                            }
                          >
                            {isWl ? 'حذف Whitelist' : 'همکاری مجاز'}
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

      {/* Code Replay Modal */}
      <Modal
        show={replayLoading || replayData !== null || replayError !== null}
        size="lg"
        onHide={() => {
          setReplayData(null);
          setReplayError(null);
          setIsPlaying(false);
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h5">
            بازپخش روند نوشتن کد — {replayTitle}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {replayError && <Alert variant="danger">{replayError}</Alert>}
          {replaySignal && (
            <div className="border rounded p-2 mb-3 bg-body-tertiary">
              <div className="fw-semibold small mb-2">
                تفکیک ۴محوره اصالت فرآیند حل (Process Authenticity Breakdown)
              </div>
              <div className="row g-2">
                {computeAuthenticityAxes(replaySignal).map((axis) => (
                  <div key={axis.label} className="col-6 col-md-3">
                    <div className="d-flex justify-content-between small mb-1">
                      <span>{axis.label}</span>
                      <span className="fw-semibold">{axis.score}٪</span>
                    </div>
                    <div className="progress" style={{ height: '6px' }}>
                      <div
                        className={`progress-bar ${
                          axis.score >= 70
                            ? 'bg-success'
                            : axis.score >= 40
                              ? 'bg-warning'
                              : 'bg-danger'
                        }`}
                        style={{ width: `${axis.score}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {replayLoading && <div className="text-center py-4">در حال بارگذاری تاریخچه کد...</div>}
          {replayData && replayFileSnapshots.length === 0 && (
            <Alert variant="warning">
              هنوز اسنپ‌شاتی برای این Workspace ثبت نشده است (اسنپ‌شات‌ها روی ارسال‌ها، توقف و
              heartbeatها ذخیره می‌شوند).
            </Alert>
          )}
          {replayData && replayFileSnapshots.length > 0 && (
            <>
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
                const jumpIndices = replayFileSnapshots
                  .map((s, i) =>
                    i > 0 && s.trigger_source !== 'initial' && s.char_delta >= LARGE_JUMP_CHARS
                      ? i
                      : -1,
                  )
                  .filter((i) => i >= 0);

                return (
                  <>
                    <ReplaySparkline
                      snapshots={replayFileSnapshots}
                      pasteEvents={replayData.telemetry}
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
                        {jumpIndices.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline-danger"
                            onClick={() => {
                              setIsPlaying(false);
                              const nextJump = jumpIndices.find((j) => j > idx) ?? jumpIndices[0];
                              setReplayIndex(nextJump);
                            }}
                          >
                            جهش بعدی ({jumpIndices.length})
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

                    <Form.Range
                      min={0}
                      max={Math.max(0, replayFileSnapshots.length - 1)}
                      value={idx}
                      onChange={(e) => {
                        setIsPlaying(false);
                        setReplayIndex(Number(e.target.value));
                      }}
                    />

                    <CodeLinesView
                      code={snap.content_text}
                      highlightedLines={[]}
                      prevCode={prevSnap?.content_text}
                    />
                  </>
                );
              })}

              {replayData.telemetry.some((t) => t.event_type === 'paste') && (
                <div className="mt-3">
                  <div className="fw-semibold small mb-1">رویدادهای Paste خارجی ثبت‌شده:</div>
                  <div className="d-flex flex-wrap gap-2">
                    {replayData.telemetry
                      .filter((t) => t.event_type === 'paste')
                      .map((t) => (
                        <Badge key={t.id} bg="danger">
                          Paste ({t.source_area}): {t.pasted_chars} کاراکتر ({t.pasted_lines} خط) —{' '}
                          {new Date(t.created_at).toLocaleTimeString('fa-IR')}
                        </Badge>
                      ))}
                  </div>
                </div>
              )}

              {replayData.telemetry.some((t) => t.event_type === 'internal_paste') && (
                <div className="mt-2">
                  <div className="text-muted small mb-1">
                    جابه‌جایی داخلی کد (Internal Copy/Cut — بدون امتیاز ریسک):
                  </div>
                  <div className="d-flex flex-wrap gap-1">
                    {replayData.telemetry
                      .filter((t) => t.event_type === 'internal_paste')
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
          <Modal.Title as="h2" className="h5">
            سوالات پیشنهادی دفاع شفاهی (تولید خودکار از AST کد)
            {oralData && ` — ${oralData.user_name ?? oralData.uid} (${oralData.qid})`}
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
              {oralData.questions.map((q) => (
                <div
                  key={`${q.line}-${q.question}`}
                  className="border rounded p-3 bg-body-tertiary"
                >
                  <div className="d-flex align-items-center gap-2 mb-2">
                    <Badge bg="dark">خط {q.line}</Badge>
                    {q.snippet && (
                      <code dir="ltr" className="small text-primary">
                        {q.snippet}
                      </code>
                    )}
                  </div>
                  <div className="fw-semibold">{q.question}</div>
                </div>
              ))}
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
                      {ref.label}
                    </option>
                  ))}
                </Form.Select>
              </div>
              {run(() => {
                const activeRef =
                  refDiffData.references[
                    Math.min(selectedRefIdx, refDiffData.references.length - 1)
                  ];
                return (
                  <div className="row g-3">
                    <div className="col-md-6">
                      <div className="fw-semibold small mb-1">
                        کد دانشجو (<code>{refDiffData.file_name}</code>)
                      </div>
                      <CodeLinesView code={refDiffData.student_code} highlightedLines={[]} />
                    </div>
                    <div className="col-md-6">
                      <div className="fw-semibold small mb-1">
                        {activeRef.label} (<code>{activeRef.file_name}</code>)
                      </div>
                      <CodeLinesView code={activeRef.code} highlightedLines={[]} />
                    </div>
                  </div>
                );
              })}
            </>
          )}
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
                href={`${baseUrl}/cluster/${clusterTimeline.question_id}/${clusterTimeline.cluster_id}/report`}
                target="_blank"
                rel="noreferrer"
                className="btn btn-sm btn-outline-dark"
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
    </div>
  );
}

InstructorAssessmentIntegrity.displayName = 'InstructorAssessmentIntegrity';
