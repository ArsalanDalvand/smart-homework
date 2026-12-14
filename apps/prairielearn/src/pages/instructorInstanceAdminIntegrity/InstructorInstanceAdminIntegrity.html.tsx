import { useRef, useState } from 'react';
import { Alert, Badge, Button, ButtonGroup, Form, Modal, Spinner, Tab, Tabs } from 'react-bootstrap';

import type { RepeatPairRow } from '../../lib/assessment-integrity.js';
import type {
  AssessmentOverviewRow,
  ChronicallyStrugglingRow,
  CleanCodeLeaderRow,
  GhostStudentRow,
  QuestionHealthRow,
  SignalPrecisionRow,
  SnapshotStorageStats,
  TermStudentRiskRow,
} from '../../lib/course-instance-integrity.js';
import { buildDeterministicBlindMap } from '../../lib/integrity-blind.shared.js';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function AssessmentRiskTrendChart({
  assessments,
  urlPrefix,
}: {
  assessments: AssessmentOverviewRow[];
  urlPrefix: string;
}) {
  const [mode, setMode] = useState<'count' | 'pct'>('count');
  const analyzed = assessments.filter((a) => a.last_run_at !== null);
  if (analyzed.length === 0) {
    return (
      <div className="text-muted small py-3 text-center">
        هنوز تحلیل یکپارچگی برای تکالیف این ترم اجرا نشده است.
      </div>
    );
  }

  const width = 760;
  const height = 160;
  const padX = 28;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const getValues = (a: AssessmentOverviewRow) => {
    if (mode === 'pct') {
      const denom = Math.max(1, a.total_submissions);
      return {
        high: Math.round((a.high_risk_count / denom) * 100),
        med: Math.round((a.medium_risk_count / denom) * 100),
      };
    }
    return { high: a.high_risk_count, med: a.medium_risk_count };
  };
  const maxVal = Math.max(
    1,
    ...analyzed.map((a) => {
      const v = getValues(a);
      return v.high + v.med;
    }),
  );
  const step = plotW / analyzed.length;
  const barW = Math.max(12, Math.min(34, step * 0.55));

  return (
    <div>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 small text-muted mb-2">
        <span>روند پرونده‌های ریسک‌دار در طول تکالیف ترم (کلیک روی هر ستون برای جزئیات)</span>
        <div className="d-flex align-items-center gap-3">
          <span>
            <span className="text-danger">■</span> ریسک بالا
          </span>
          <span>
            <span className="text-warning">■</span> ریسک متوسط
          </span>
          <ButtonGroup size="sm" aria-label="حالت نمایش نمودار">
            <Button
              variant={mode === 'count' ? 'secondary' : 'outline-secondary'}
              onClick={() => setMode('count')}
            >
              تعداد
            </Button>
            <Button
              variant={mode === 'pct' ? 'secondary' : 'outline-secondary'}
              onClick={() => setMode('pct')}
            >
              درصد
            </Button>
          </ButtonGroup>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-100"
        style={{ height: '160px', display: 'block' }}
        role="img"
        aria-label="نمودار روند ریسک در طول ترم"
      >
        <line
          x1={padX}
          y1={padTop + plotH}
          x2={width - padX}
          y2={padTop + plotH}
          stroke="var(--bs-border-color, #dee2e6)"
        />
        {analyzed.map((a, idx) => {
          const x = padX + idx * step + (step - barW) / 2;
          const v = getValues(a);
          const highH = (v.high / maxVal) * plotH;
          const medH = (v.med / maxVal) * plotH;
          const label = (a.tid ?? a.title ?? `#${a.assessment_id}`).slice(0, 14);
          const unit = mode === 'pct' ? '٪' : ' نفر';
          return (
            <a
              key={a.assessment_id}
              href={`${urlPrefix}/assessment/${a.assessment_id}/integrity`}
              style={{ textDecoration: 'none' }}
            >
              <rect
                x={x}
                y={padTop + plotH - highH - medH}
                width={barW}
                height={medH}
                rx={2}
                fill="#ffc107"
              >
                <title>
                  {a.title ?? a.tid}: {v.med}
                  {unit} ریسک متوسط
                </title>
              </rect>
              <rect
                x={x}
                y={padTop + plotH - highH}
                width={barW}
                height={highH}
                rx={2}
                fill="#dc3545"
              >
                <title>
                  {a.title ?? a.tid}: {v.high}
                  {unit} ریسک بالا / {a.flagged_pairs} جفت مشابه
                </title>
              </rect>
              <text
                x={x + barW / 2}
                y={height - 10}
                textAnchor="middle"
                fontSize="10"
                fill="var(--bs-secondary-color, #6c757d)"
              >
                {label}
              </text>
            </a>
          );
        })}
      </svg>
    </div>
  );
}

export function InstructorInstanceAdminIntegrity({
  courseInstanceName,
  urlPrefix,
  csrfToken,
  canEdit,
  assessments,
  repeatPairs,
  chronicallyStruggling,
  ghostStudents = [],
  questionHealth,
  cleanCodeLeaders,
  signalPrecision = [],
  storageStats,
  termRiskRanking = [],
}: {
  courseInstanceName: string;
  urlPrefix: string;
  csrfToken: string;
  canEdit: boolean;
  assessments: AssessmentOverviewRow[];
  repeatPairs: RepeatPairRow[];
  chronicallyStruggling: ChronicallyStrugglingRow[];
  ghostStudents?: GhostStudentRow[];
  questionHealth: QuestionHealthRow[];
  cleanCodeLeaders: CleanCodeLeaderRow[];
  signalPrecision?: SignalPrecisionRow[];
  storageStats: SnapshotStorageStats;
  termRiskRanking?: TermStudentRiskRow[];
}) {
  const [retentionDays, setRetentionDays] = useState(30);
  const [previewStats, setPreviewStats] = useState<SnapshotStorageStats>(storageStats);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [showPruneModal, setShowPruneModal] = useState(false);
  const pruneFormRef = useRef<HTMLFormElement | null>(null);
  const [blindMode, setBlindMode] = useState(false);
  const [riskFilter, setRiskFilter] = useState<'all' | 'confirmed' | 'unreviewed' | 'repeat'>('all');

  const previewAbortRef = useRef<AbortController | null>(null);

  const handleRetentionDaysChange = (nextDays: number) => {
    setRetentionDays(nextDays);
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLoading(true);
    void fetch(
      `${urlPrefix}/instance_admin/integrity/prune_preview.json?retention_days=${nextDays}`,
      { signal: controller.signal },
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!controller.signal.aborted && data && typeof data.prunable_candidates === 'number') {
          setPreviewStats(data as SnapshotStorageStats);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false);
      });
  };

  const allUserIds = [
    ...termRiskRanking.map((r) => r.user_id),
    ...repeatPairs.flatMap((rp) => [rp.user_id_a, rp.user_id_b]),
    ...chronicallyStruggling.map((st) => st.user_id),
    ...ghostStudents.map((g) => g.user_id),
    ...cleanCodeLeaders.map((st) => st.user_id),
  ];
  const blindMap = blindMode ? buildDeterministicBlindMap(allUserIds) : null;
  const formatName = (userId: string, name: string | null, uid: string) =>
    blindMap?.get(userId) ?? name ?? uid;
  const formatUid = (userId: string, uid: string) => (blindMap ? (blindMap.get(userId) ?? 'ناشناس') : uid);

  const filteredRiskRows = termRiskRanking.filter((r) => {
    if (riskFilter === 'confirmed') return r.confirmed_count > 0;
    if (riskFilter === 'unreviewed') return r.unreviewed_count > 0;
    if (riskFilter === 'repeat') return r.flagged_assessments >= 2 || r.repeat_pair_count > 0;
    return true;
  });

  const totalHighRisk = assessments.reduce((sum, a) => sum + a.high_risk_count, 0);
  const totalPairs = assessments.reduce((sum, a) => sum + a.flagged_pairs, 0);
  const baselineCount = assessments.filter((a) => a.is_baseline).length;
  const scoringVersions = new Set(
    assessments.filter((a) => a.last_run_at != null).map((a) => a.scoring_version),
  );

  return (
    <div dir="rtl">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-4">
        <div>
          <h1 className="h4 mb-1">داشبورد کلان یکپارچگی و رصد آموزشی کل ترم</h1>
          <div className="text-muted small">
            {courseInstanceName} — نمای تجمیعی تکالیف، شبکه‌های تکراری، رادار افت تحصیلی و سلامت سوالات
          </div>
        </div>
        <div className="d-flex flex-wrap align-items-center gap-2">
          <Form.Check
            checked={blindMode}
            className="small fw-semibold mb-0"
            id="term-blind-mode-switch"
            label="حالت بررسی کور (Blind Mode)"
            type="switch"
            onChange={(e) => setBlindMode(e.target.checked)}
          />
          <Badge bg="light" text="dark" className="border p-2 fw-normal">
            <i className="bi bi-geo-alt text-success me-1" aria-hidden="true" />
            تعداد تکالیف لنگر کلاسی (Baseline): <strong>{baselineCount}</strong>
          </Badge>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="row g-3 mb-4">
        <div className="col-6 col-md-3">
          <div className="card border-danger border-opacity-50 shadow-sm h-100">
            <div className="card-body">
              <div className="text-danger small">کل موارد ریسک بالا در ترم</div>
              <div className="fs-3 fw-bold text-danger">{totalHighRisk}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-warning border-opacity-50 shadow-sm h-100">
            <div className="card-body">
              <div className="text-warning-emphasis small">جفت‌های تکراری (۲+ تکلیف)</div>
              <div className="fs-3 fw-bold text-warning-emphasis">{repeatPairs.length}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body">
              <div className="text-muted small">دانشجویان در معرض افت (۲+ تکلیف)</div>
              <div className="fs-3 fw-bold">{chronicallyStruggling.length}</div>
            </div>
          </div>
        </div>
        <div className="col-6 col-md-3">
          <div className="card border-0 shadow-sm h-100">
            <div className="card-body">
              <div className="text-muted small">جفت‌های مشابه شناسایی‌شده</div>
              <div className="fs-3 fw-bold">{totalPairs}</div>
            </div>
          </div>
        </div>
      </div>

      <Tabs defaultActiveKey="overview" className="mb-3">
        <Tab eventKey="overview" title={`روند تکالیف (${assessments.length})`}>
          {scoringVersions.size > 1 && (
            <Alert variant="info" className="small py-2">
              توجه: برخی تکالیف با نسخه قدیمی فرمول امتیازدهی (v1) و برخی با نسخه جدید (v2) تحلیل
              شده‌اند. برای مقایسه دقیق‌تر روند ترم، تکالیف قدیمی را مجدداً تحلیل کنید.
            </Alert>
          )}
          <div className="card mb-4">
            <div className="card-body">
              <AssessmentRiskTrendChart assessments={assessments} urlPrefix={urlPrefix} />
            </div>
          </div>

          {signalPrecision.length > 0 && (
            <div className="card mb-4">
              <div className="card-header fw-semibold">
                دقت واقعی سیگنال‌ها بر اساس بررسی‌های کادر آموزشی (TA Precision Feedback)
              </div>
              <div className="table-responsive">
                <table className="table table-sm align-middle mb-0">
                  <thead>
                    <tr>
                      <th>کد سیگنال</th>
                      <th>تأییدشده</th>
                      <th>تبرئه‌شده</th>
                      <th>دقت (Precision)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {signalPrecision.map((sp) => {
                      const pct = Math.round(
                        (sp.confirmed_count / Math.max(1, sp.total_reviewed)) * 100,
                      );
                      return (
                        <tr key={sp.signal_code}>
                          <td>
                            <code>{sp.signal_code}</code>
                          </td>
                          <td>
                            <Badge bg="danger">{sp.confirmed_count}</Badge>
                          </td>
                          <td>
                            <Badge bg="success">{sp.cleared_count}</Badge>
                          </td>
                          <td>
                            <Badge
                              bg={pct >= 70 ? 'success' : pct >= 40 ? 'warning' : 'secondary'}
                              text={pct >= 40 && pct < 70 ? 'dark' : undefined}
                            >
                              {pct}٪ ({sp.total_reviewed} پرونده)
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header fw-semibold">وضعیت تحلیل یکپارچگی به تفکیک تکالیف ترم</div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>تکلیف</th>
                    <th>نقش</th>
                    <th>ارسال‌های تحلیل‌شده</th>
                    <th>ریسک بالا</th>
                    <th>ریسک متوسط</th>
                    <th>جفت‌های مشابه</th>
                    <th>آخرین تحلیل</th>
                    <th>داشبورد</th>
                  </tr>
                </thead>
                <tbody>
                  {assessments.map((a) => (
                    <tr key={a.assessment_id}>
                      <td>
                        <div className="fw-semibold">{a.title ?? a.tid}</div>
                        {a.tid && <code className="small">{a.tid}</code>}
                      </td>
                      <td>
                        {a.is_baseline ? (
                          <Badge bg="success">لنگر کلاسی (Baseline)</Badge>
                        ) : (
                          <span className="text-muted small">تکلیف عادی</span>
                        )}
                      </td>
                      <td>{a.last_run_at ? a.total_submissions : '—'}</td>
                      <td>
                        {a.high_risk_count > 0 ? (
                          <Badge bg="danger">{a.high_risk_count}</Badge>
                        ) : (
                          '۰'
                        )}
                      </td>
                      <td>
                        {a.medium_risk_count > 0 ? (
                          <Badge bg="warning" text="dark">
                            {a.medium_risk_count}
                          </Badge>
                        ) : (
                          '۰'
                        )}
                      </td>
                      <td>{a.flagged_pairs}</td>
                      <td className="small text-muted">
                        {a.last_run_at
                          ? new Date(a.last_run_at).toLocaleString('fa-IR')
                          : 'اجرا نشده'}
                      </td>
                      <td>
                        <a
                          href={`${urlPrefix}/assessment/${a.assessment_id}/integrity`}
                          className="btn btn-sm btn-outline-primary"
                        >
                          مشاهده داشبورد
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Tab>

        <Tab
          eventKey="term-risk"
          title={`رتبه‌بندی ریسک کل ترم (${termRiskRanking.length})`}
        >
          <div className="card">
            <div className="card-header d-flex flex-wrap justify-content-between align-items-center gap-2">
              <div>
                <div className="fw-semibold">
                  لیدربورد داخلی ریسک کل ترم (فقط ویژه استاد و TA — بر اساس Flag & Verify)
                </div>
                <div className="small text-muted">
                  جمع و بیشینه امتیاز ریسک در آخرین تحلیل‌های تکمیل‌شده + تفکیک وضعیت بررسی (هرگز به دانشجویان نمایش داده نمی‌شود)
                </div>
              </div>
              <div className="d-flex flex-wrap align-items-center gap-2">
                <div className="btn-group btn-group-sm" role="group" aria-label="فیلتر ریسک ترم">
                  <Button
                    variant={riskFilter === 'all' ? 'primary' : 'outline-secondary'}
                    onClick={() => setRiskFilter('all')}
                  >
                    همه ({termRiskRanking.length})
                  </Button>
                  <Button
                    variant={riskFilter === 'confirmed' ? 'danger' : 'outline-secondary'}
                    onClick={() => setRiskFilter('confirmed')}
                  >
                    تأییدشده ({termRiskRanking.filter((r) => r.confirmed_count > 0).length})
                  </Button>
                  <Button
                    variant={riskFilter === 'unreviewed' ? 'warning' : 'outline-secondary'}
                    onClick={() => setRiskFilter('unreviewed')}
                  >
                    نیازمند بررسی ({termRiskRanking.filter((r) => r.unreviewed_count > 0).length})
                  </Button>
                  <Button
                    variant={riskFilter === 'repeat' ? 'info' : 'outline-secondary'}
                    onClick={() => setRiskFilter('repeat')}
                  >
                    تکرارشونده ۲+
                  </Button>
                </div>
                <a
                  href={`${urlPrefix}/instance_admin/integrity/risk-ranking.csv${blindMode ? '?blind=1' : ''}`}
                  className="btn btn-sm btn-outline-success"
                >
                  <i className="bi bi-download me-1" aria-hidden="true" />
                  خروجی CSV
                </a>
              </div>
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>رتبه</th>
                    <th>دانشجو</th>
                    <th>بیشینه / مجموع ریسک</th>
                    <th>تمرین‌های پرچم‌خورده</th>
                    <th>وضعیت بررسی (تأیید / مشکوک / باز / تبرئه)</th>
                    <th>هم‌تقلبی تکراری</th>
                    <th>پرش به پرونده</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRiskRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center text-muted py-4">
                        موردی با این فیلتر یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredRiskRows.map((row, idx) => (
                      <tr key={row.user_id}>
                        <td className="fw-bold">{idx + 1}</td>
                        <td>
                          <div className="fw-semibold">
                            {formatName(row.user_id, row.user_name, row.uid)}
                          </div>
                          <div className="small text-muted">{formatUid(row.user_id, row.uid)}</div>
                        </td>
                        <td>
                          <Badge
                            bg={
                              row.max_risk >= 70
                                ? 'danger'
                                : row.max_risk >= 40
                                  ? 'warning'
                                  : 'secondary'
                            }
                            text={row.max_risk >= 40 && row.max_risk < 70 ? 'dark' : undefined}
                            className="me-1"
                          >
                            بیشینه {row.max_risk}
                          </Badge>
                          <span className="small text-muted">مجموع {row.sum_risk}</span>
                        </td>
                        <td>
                          <Badge bg={row.flagged_assessments >= 2 ? 'danger' : 'secondary'}>
                            {row.flagged_assessments} تکلیف
                          </Badge>
                        </td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {row.confirmed_count > 0 && (
                              <Badge bg="danger">{row.confirmed_count} تأییدشده</Badge>
                            )}
                            {row.suspicious_count > 0 && (
                              <Badge bg="warning" text="dark">
                                {row.suspicious_count} مشکوک/دفاع
                              </Badge>
                            )}
                            {row.unreviewed_count > 0 && (
                              <Badge bg="secondary">{row.unreviewed_count} بررسی‌نشده</Badge>
                            )}
                            {row.cleared_count > 0 && (
                              <Badge bg="success">{row.cleared_count} تبرئه</Badge>
                            )}
                          </div>
                        </td>
                        <td>
                          {row.repeat_pair_count > 0 ? (
                            <Badge bg="warning" text="dark">
                              {row.repeat_pair_count} هم‌کلاسی
                            </Badge>
                          ) : (
                            <span className="text-muted small">۰</span>
                          )}
                        </td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {row.assessment_refs.slice(0, 4).map((ref) => {
                              const [aid, label] = ref.split('::');
                              return (
                                <a
                                  key={ref}
                                  href={`${urlPrefix}/assessment/${aid}/integrity`}
                                  className="badge bg-body-tertiary text-body border text-decoration-none"
                                >
                                  {label || aid}
                                </a>
                              );
                            })}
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

        <Tab eventKey="repeat" title={`شبکه تکرار کل ترم (${repeatPairs.length})`}>
          <div className="card">
            <div className="card-header fw-semibold">
              جفت‌های دارای تشابه تکراری در ۲ تکلیف یا بیشتر (بدون جفت‌های Whitelistشده)
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجوی اول</th>
                    <th>دانشجوی دوم</th>
                    <th>تعداد تکالیف مشابه</th>
                    <th>تأییدشده / مشکوک</th>
                    <th>میانگین بیشینه تشابه</th>
                    <th>تکالیف مشترک</th>
                  </tr>
                </thead>
                <tbody>
                  {repeatPairs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center text-muted py-4">
                        جفت تکراری در طول ترم ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    repeatPairs.map((rp) => (
                      <tr key={`${rp.user_id_a}-${rp.user_id_b}`}>
                        <td>
                          <div className="fw-semibold">{formatName(rp.user_id_a, rp.name_a, rp.uid_a)}</div>
                          <div className="small text-muted">{formatUid(rp.user_id_a, rp.uid_a)}</div>
                        </td>
                        <td>
                          <div className="fw-semibold">{formatName(rp.user_id_b, rp.name_b, rp.uid_b)}</div>
                          <div className="small text-muted">{formatUid(rp.user_id_b, rp.uid_b)}</div>
                        </td>
                        <td>
                          <Badge bg="danger">{rp.assessment_count} تکلیف</Badge>{' '}
                          {rp.total_question_pairs > 0 && (
                            <span className="small text-muted">
                              ({rp.total_question_pairs} سوال)
                            </span>
                          )}
                        </td>
                        <td>
                          {rp.confirmed_count > 0 && (
                            <Badge bg="danger" className="me-1">
                              {rp.confirmed_count} تأییدشده
                            </Badge>
                          )}
                          {rp.suspicious_count > 0 && (
                            <Badge bg="warning" text="dark">
                              {rp.suspicious_count} مشکوک
                            </Badge>
                          )}
                          {rp.confirmed_count === 0 && rp.suspicious_count === 0 && (
                            <span className="text-muted small">بررسی‌نشده</span>
                          )}
                        </td>
                        <td>{rp.avg_similarity}٪</td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {rp.assessment_tids.map((tid) => (
                              <Badge key={tid} bg="light" text="dark" className="border">
                                {tid}
                              </Badge>
                            ))}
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

        <Tab eventKey="health" title={`شاخص سلامت سوالات (${questionHealth.length})`}>
          <div className="card">
            <div className="card-header fw-semibold">
              تشخیص خودکار سوالات مبهم یا بدتنظیم در کل ترم (مرتب‌شده از کمترین نرخ قبولی)
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>تکلیف / سوال</th>
                    <th>تعداد دانشجو</th>
                    <th>نرخ قبولی</th>
                    <th>میانگین تلاش</th>
                    <th>ریسک بالا</th>
                    <th>میانگین Paste</th>
                    <th>تشخیص سلامت سوال</th>
                  </tr>
                </thead>
                <tbody>
                  {questionHealth.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center text-muted py-4">
                        داده کافی (حداقل ۳ دانشجو در هر سوال) هنوز ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    questionHealth.map((q) => {
                      const passPct =
                        q.total_students > 0
                          ? Math.round((q.passed_students / q.total_students) * 100)
                          : 0;
                      const highRiskPct =
                        q.total_students > 0
                          ? Math.round((q.high_risk_count / q.total_students) * 100)
                          : 0;
                      const flags: string[] = [];
                      if (passPct < 50) flags.push('نرخ قبولی پایین');
                      if (q.avg_attempts >= 5) flags.push('تلاش بالا — احتمال ابهام');
                      if (highRiskPct >= 30 || q.avg_pasted_chars >= 180) {
                        flags.push('جهش ریسک/Paste');
                      }
                      return (
                        <tr key={`${q.assessment_id}-${q.question_id}`}>
                          <td>
                            <a
                              href={`${urlPrefix}/assessment/${q.assessment_id}/integrity`}
                              className="fw-semibold text-decoration-none"
                            >
                              {q.question_title ?? q.qid}
                            </a>
                            <div className="small text-muted">
                              <code>{q.assessment_tid}</code> / <code>{q.qid}</code>
                            </div>
                          </td>
                          <td>{q.total_students}</td>
                          <td>
                            <Badge
                              bg={passPct < 50 ? 'danger' : passPct < 75 ? 'warning' : 'success'}
                              text={passPct >= 50 && passPct < 75 ? 'dark' : undefined}
                            >
                              {passPct}٪
                            </Badge>
                          </td>
                          <td>{q.avg_attempts}</td>
                          <td>{q.high_risk_count}</td>
                          <td>{q.avg_pasted_chars}</td>
                          <td>
                            <div className="d-flex flex-wrap gap-1">
                              {flags.length === 0 ? (
                                <Badge bg="success">سالم</Badge>
                              ) : (
                                flags.map((f) => (
                                  <Badge key={f} bg="warning" text="dark">
                                    {f}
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
        </Tab>

        <Tab
          eventKey="at-risk"
          title={`رادار افت تحصیلی (${chronicallyStruggling.length + ghostStudents.length})`}
        >
          <div className="card mb-4">
            <div className="card-header fw-semibold d-flex flex-wrap justify-content-between align-items-center gap-2">
              <span>
                دانشجویانی که در ۲ تکلیف یا بیشتر دچار گیر افتادن (۴+ تلاش بدون نمره کامل) شده‌اند
              </span>
              <a
                href={`${urlPrefix}/instance_admin/integrity/at-risk.csv${blindMode ? '?blind=1' : ''}`}
                className="btn btn-sm btn-outline-secondary"
              >
                <i className="bi bi-filetype-csv me-1" aria-hidden="true" />
                دریافت CSV رادار
              </a>
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجو</th>
                    <th>تعداد تکالیف چالش‌دار</th>
                    <th>تعداد سوالات گیرکرده</th>
                    <th>کل تلاش‌ها</th>
                    <th>تکالیف</th>
                  </tr>
                </thead>
                <tbody>
                  {chronicallyStruggling.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted py-4">
                        در حال حاضر دانشجوی در معرض افت تحصیلی پیوسته شناسایی نشده است.
                      </td>
                    </tr>
                  ) : (
                    chronicallyStruggling.map((st) => (
                      <tr key={st.user_id}>
                        <td>
                          <div className="fw-semibold">
                            {formatName(st.user_id, st.user_name, st.uid)}
                          </div>
                          <div className="small text-muted">{formatUid(st.user_id, st.uid)}</div>
                        </td>
                        <td>
                          <Badge bg="danger">{st.struggled_assessments} تکلیف</Badge>
                        </td>
                        <td>{st.struggled_questions} سوال</td>
                        <td>{st.total_attempts}</td>
                        <td>
                          <div className="d-flex flex-wrap gap-1">
                            {st.assessment_tids.map((tid) => (
                              <Badge key={tid} bg="light" text="dark" className="border">
                                {tid}
                              </Badge>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header fw-semibold">
              دانشجویان خاموش (Ghost Radar — ثبت‌نام‌شده ولی در ۲+ تکلیف اخیر هیچ ارسالی نداشته‌اند)
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>دانشجو</th>
                    <th>تعداد تکالیف بررسی‌شده بدون ارسال</th>
                    <th>آخرین فعالیت ثبت‌شده</th>
                  </tr>
                </thead>
                <tbody>
                  {ghostStudents.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="text-center text-muted py-4">
                        همه دانشجویان در تکالیف اخیر حداقل یک فعالیت داشته‌اند.
                      </td>
                    </tr>
                  ) : (
                    ghostStudents.map((g) => (
                      <tr key={g.user_id}>
                        <td>
                          <div className="fw-semibold">
                            {formatName(g.user_id, g.user_name, g.uid)}
                          </div>
                          <div className="small text-muted">{formatUid(g.user_id, g.uid)}</div>
                        </td>
                        <td>
                          <Badge bg="secondary">{g.checked_assessments} تکلیف</Badge>
                        </td>
                        <td className="small text-muted" dir="ltr">
                          {g.last_submission_at ?? 'هرگز'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Tab>

        <Tab eventKey="kudos" title={`تابلوی افتخار کد اصیل (${cleanCodeLeaders.length})`}>
          <div className="card">
            <div className="card-header fw-semibold">
              دانشجویان برتر از نظر دریافت نشان تشویق (Clean Code Kudos) در این ترم
            </div>
            <div className="table-responsive">
              <table className="table table-sm table-hover align-middle mb-0">
                <thead>
                  <tr>
                    <th>رتبه</th>
                    <th>دانشجو</th>
                    <th>تعداد تشویق (Kudos)</th>
                  </tr>
                </thead>
                <tbody>
                  {cleanCodeLeaders.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="text-center text-muted py-4">
                        هنوز نشان تشویقی در این ترم ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    cleanCodeLeaders.map((st, idx) => (
                      <tr key={st.user_id}>
                        <td className="fw-bold">{idx + 1}</td>
                        <td>
                          <div className="fw-semibold">
                            {formatName(st.user_id, st.user_name, st.uid)}
                          </div>
                          <div className="small text-muted">{formatUid(st.user_id, st.uid)}</div>
                        </td>
                        <td>
                          <Badge bg="success">
                            <i className="bi bi-award me-1" aria-hidden="true" />
                            {st.kudos_count}
                          </Badge>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </Tab>

        <Tab eventKey="retention" title="نگهداری و فشرده‌سازی داده">
          <div className="card">
            <div className="card-header fw-semibold">
              مدیریت حجم اسنپ‌شات‌های Workspace (Snapshot Retention Policy)
            </div>
            <div className="card-body">
              <div className="row g-3 mb-3">
                <div className="col-md-3">
                  <div className="border rounded p-3">
                    <div className="small text-muted">تعداد کل اسنپ‌شات‌های ذخیره‌شده</div>
                    <div className="fs-4 fw-bold">{previewStats.total_snapshots}</div>
                  </div>
                </div>
                <div className="col-md-3">
                  <div className="border rounded p-3">
                    <div className="small text-muted">حجم کل متن اسنپ‌شات‌ها</div>
                    <div className="fs-4 fw-bold">{formatBytes(previewStats.total_bytes)}</div>
                  </div>
                </div>
                <div className="col-md-3">
                  <div className="border rounded p-3">
                    <div className="small text-muted">
                      کاندیداهای قدیمی‌تر از {retentionDays} روز
                    </div>
                    <div className="fs-4 fw-bold">
                      {previewLoading ? (
                        <Spinner animation="border" size="sm" />
                      ) : (
                        previewStats.prunable_candidates
                      )}
                    </div>
                  </div>
                </div>
                <div className="col-md-3">
                  <div className="border rounded p-3">
                    <div className="small text-muted">فضای قابل آزادسازی (Dry-Run)</div>
                    <div className="fs-4 fw-bold text-success">
                      {previewLoading ? (
                        <Spinner animation="border" size="sm" />
                      ) : (
                        formatBytes(previewStats.reclaimable_bytes)
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <Alert variant="info" className="small">
                پاک‌سازی هوشمند <strong>تنها اسنپ‌شات‌های میانی (heartbeat)</strong> مربوط به
                Workspaceهای سالم (در تکالیف تحلیل‌شده و به‌روز) را حذف می‌کند و{' '}
                <strong>اولین و آخرین (submit) اسنپ‌شات</strong> و همچنین{' '}
                <strong>تمامی مدارک پرونده‌های مشکوک/پرریسک و تکالیف تحلیل‌نشده</strong> را به‌طور
                کامل حفظ می‌کند.
              </Alert>

              {canEdit && (
                <form
                  ref={pruneFormRef}
                  method="POST"
                  className="d-flex flex-wrap align-items-center gap-2"
                >
                  <input type="hidden" name="__csrf_token" value={csrfToken} />
                  <input type="hidden" name="__action" value="prune_snapshots" />
                  <Form.Label htmlFor="retention-days" className="mb-0 small">
                    پاک‌سازی اسنپ‌شات‌های میانی سالم قدیمی‌تر از:
                  </Form.Label>
                  <Form.Select
                    id="retention-days"
                    name="retention_days"
                    size="sm"
                    style={{ width: 'auto' }}
                    value={retentionDays}
                    onChange={(e) => handleRetentionDaysChange(Number(e.target.value))}
                  >
                    <option value={14}>۱۴ روز</option>
                    <option value={30}>۳۰ روز (پیشنهادی)</option>
                    <option value={60}>۶۰ روز</option>
                    <option value={90}>۹۰ روز</option>
                  </Form.Select>
                  <Button
                    disabled={previewLoading || previewStats.prunable_candidates === 0}
                    size="sm"
                    type="button"
                    variant="outline-danger"
                    onClick={() => setShowPruneModal(true)}
                  >
                    <i aria-hidden="true" className="bi bi-trash me-1" />
                    پیش‌نمایش و اجرای پاک‌سازی ایمن
                  </Button>
                </form>
              )}

              <Modal dir="rtl" show={showPruneModal} centered onHide={() => setShowPruneModal(false)}>
                <Modal.Header closeButton>
                  <Modal.Title className="h6">تأیید پاک‌سازی اسنپ‌شات‌های میانی</Modal.Title>
                </Modal.Header>
                <Modal.Body className="small">
                  <p className="mb-2">
                    آیا مطمئن هستید که می‌خواهید{' '}
                    <strong>{previewStats.prunable_candidates} اسنپ‌شات میانی سالم</strong>{' '}
                    قدیمی‌تر از <strong>{retentionDays} روز</strong> را حذف کنید؟
                  </p>
                  <p className="mb-0 text-muted">
                    حجم تقریبی آزادسازی:{' '}
                    <strong className="text-success">
                      {formatBytes(previewStats.reclaimable_bytes)}
                    </strong>
                    . اولین و آخرین اسنپ‌شات هر سوال و همه شواهد پرونده‌های مشکوک/تکالیف تحلیل‌نشده
                    دست‌نخورده باقی می‌مانند.
                  </p>
                </Modal.Body>
                <Modal.Footer>
                  <Button variant="secondary" size="sm" onClick={() => setShowPruneModal(false)}>
                    انصراف
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setShowPruneModal(false);
                      pruneFormRef.current?.submit();
                    }}
                  >
                    بله، پاک‌سازی اجرا شود
                  </Button>
                </Modal.Footer>
              </Modal>
            </div>
          </div>
        </Tab>
      </Tabs>
    </div>
  );
}

InstructorInstanceAdminIntegrity.displayName = 'InstructorInstanceAdminIntegrity';
