import { useState } from 'react';
import { Badge } from 'react-bootstrap';

import { run } from '@prairielearn/run';

import { TimezoneContext } from '../../components/FriendlyDate.js';
import type { StudentStylometryHistoryRow } from '../../lib/assessment-integrity.js';
import { setCookieClient } from '../../lib/client/cookie.js';
import { type StaffAuditEvent, type StaffStudentLabel } from '../../lib/client/safe-db-types.js';
import { type StaffGradebookRow } from '../../lib/gradebook.shared.js';
import { createCourseInstanceTrpcClient } from '../../trpc/courseInstance/client.js';

import { OverviewCard, type UserDetail } from './components/OverviewCard.js';
import { StudentAuditEventsTable } from './components/StudentAuditEventsTable.js';
import { StudentGradebookTable } from './components/StudentGradebookTable.js';

interface StudentDetailProps {
  auditEvents: StaffAuditEvent[];
  gradebookRows: StaffGradebookRow[];
  stylometryHistory: StudentStylometryHistoryRow[];
  priorPythonExperience?: boolean;
  experienceNote?: string | null;
  student: UserDetail;
  studentLabels: StaffStudentLabel[];
  availableStudentLabels: StaffStudentLabel[];
  urlPrefix: string;
  courseInstanceUrl: string;
  courseInstanceId: string;
  csrfToken: string;
  trpcCsrfToken: string;
  hasCoursePermissionEdit?: boolean;
  hasCourseInstancePermissionEdit?: boolean;
  hasModernPublishing: boolean;
}

export function InstructorStudentDetail({
  auditEvents,
  gradebookRows,
  stylometryHistory,
  priorPythonExperience = false,
  experienceNote = null,
  student,
  studentLabels: initialStudentLabels,
  availableStudentLabels: initialAvailableStudentLabels,
  urlPrefix,
  courseInstanceUrl,
  courseInstanceId,
  csrfToken,
  trpcCsrfToken,
  hasCoursePermissionEdit,
  hasCourseInstancePermissionEdit,
  hasModernPublishing,
}: StudentDetailProps) {
  const { user, course_instance } = student;
  const [trpcClient] = useState(() =>
    createCourseInstanceTrpcClient({ csrfToken: trpcCsrfToken, courseInstanceId }),
  );

  const handleViewGradebookAsStudent = () => {
    if (!user) throw new Error('User is required');
    setCookieClient(['pl_requested_uid', 'pl2_requested_uid'], user.uid);
    setCookieClient(['pl_requested_data_changed', 'pl2_requested_data_changed'], 'true');
    window.location.href = `${courseInstanceUrl}/gradebook`;
  };

  return (
    <TimezoneContext value={course_instance.display_timezone}>
      <OverviewCard
        student={student}
        initialStudentLabels={initialStudentLabels}
        initialAvailableStudentLabels={initialAvailableStudentLabels}
        courseInstanceUrl={courseInstanceUrl}
        csrfToken={csrfToken}
        trpcClient={trpcClient}
        hasCoursePermissionEdit={hasCoursePermissionEdit ?? false}
        hasCourseInstancePermissionEdit={hasCourseInstancePermissionEdit ?? false}
        hasModernPublishing={hasModernPublishing}
      />

      <div className="card mb-4">
        <div className="card-header bg-primary text-white d-flex align-items-center justify-content-between">
          <h2 className="mb-0">دفتر نمرات</h2>
          {user && (
            <button
              type="button"
              className="btn btn-sm btn-light d-flex flex-row align-items-center gap-1"
              onClick={handleViewGradebookAsStudent}
            >
              <i className="fas fa-book" aria-hidden="true" />
              <span>مشاهده دفتر نمرات با دید دانشجو</span>
            </button>
          )}
        </div>
        <StudentGradebookTable rows={gradebookRows} urlPrefix={urlPrefix} />
      </div>

      {(stylometryHistory.length > 0 || priorPythonExperience) &&
        run(() => {
          const ignoredStyles = new Set(['unknown', 'none', 'insufficient']);
          const normalizedStyles = new Set(
            stylometryHistory
              .filter((r) => r.stylometry_json.var_count >= 4)
              .map((r) =>
                r.stylometry_json.naming_style === 'lowercase_word'
                  ? 'snake_case'
                  : r.stylometry_json.naming_style,
              )
              .filter((s) => s && !ignoredStyles.has(s)),
          );
          const maxDriftScore = Math.max(0, ...stylometryHistory.map((r) => r.drift_score));
          const hasDrift = maxDriftScore >= 45 || normalizedStyles.size >= 2;
          const baselineRows = stylometryHistory.filter((r) => r.is_baseline);
          const baselinePep8 =
            baselineRows.length > 0
              ? Math.round(
                  (baselineRows.reduce((sum, r) => sum + r.stylometry_json.pep8_spacing_ratio, 0) /
                    baselineRows.length) *
                    100,
                )
              : null;

          return (
            <div className="card mb-4" dir="rtl">
              <div className="card-header bg-primary text-white d-flex flex-wrap align-items-center justify-content-between gap-2">
                <div className="d-flex align-items-center gap-2">
                  <h2 className="mb-0">پروفایل سبک و اصالت کدنویسی (Stylometry)</h2>
                  {priorPythonExperience && (
                    <Badge bg="info" text="dark">
                      آشنا به پایتون پیشرفته
                    </Badge>
                  )}
                </div>
                <div className="d-flex align-items-center gap-2">
                  {hasDrift && (
                    <Badge bg="warning" text="dark">
                      هشدار تغییر سبک (Drift: {maxDriftScore})
                    </Badge>
                  )}
                  {hasCourseInstancePermissionEdit && user && (
                    <form method="POST" className="d-inline">
                      <input type="hidden" name="__csrf_token" value={csrfToken} />
                      <input type="hidden" name="__action" value="toggle_prior_python_experience" />
                      <input
                        type="hidden"
                        name="prior_python_experience"
                        value={priorPythonExperience ? 'false' : 'true'}
                      />
                      <button
                        type="submit"
                        className="btn btn-sm btn-light"
                        title="در صورت فعال بودن، سیگنال‌های ساختار تدریس‌نشده (مثل comprehension و type hints) صرفاً اطلاع‌رسانی می‌شوند و بدون تأثیر بر Paste/AST/واترمارک هستند."
                      >
                        {priorPythonExperience
                          ? 'لغو برچسب پایتون پیشرفته'
                          : 'علامت‌گذاری: آشنا به پایتون پیشرفته'}
                      </button>
                    </form>
                  )}
                </div>
              </div>
              {(baselineRows.length > 0 || experienceNote || stylometryHistory.length >= 2) && (
                <div className="card-body border-bottom py-2 d-flex flex-wrap align-items-center justify-content-between gap-3 bg-body-tertiary">
                  <div className="small">
                    {baselineRows.length > 0 ? (
                      <span>
                        <Badge bg="success" className="me-1">
                          پروفایل پایه حضوری ({baselineRows.length} نمونه)
                        </Badge>
                        میانگین PEP8 کلاسی:{' '}
                        <strong>{baselinePep8 != null ? `${baselinePep8}٪` : '—'}</strong>
                      </span>
                    ) : (
                      <span className="text-muted">
                        نمونه تمرین کلاسی حضوری (Baseline) برای این دانشجو ثبت نشده است.
                      </span>
                    )}
                    {experienceNote && <span className="ms-2 text-muted">({experienceNote})</span>}
                  </div>
                  {stylometryHistory.length >= 2 && (
                    <svg
                      viewBox="0 0 220 40"
                      style={{ width: '220px', height: '40px', display: 'block' }}
                      role="img"
                      aria-label="نمودار روند ریسک و سبک"
                    >
                      {run(() => {
                        const pts = stylometryHistory.map((r, i) => ({
                          x: 10 + (i / (stylometryHistory.length - 1)) * 200,
                          y: 34 - (Math.min(100, r.risk_score) / 100) * 26,
                          r,
                        }));
                        const poly = pts
                          .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                          .join(' ');
                        return (
                          <>
                            <polyline
                              fill="none"
                              stroke="var(--bs-primary)"
                              strokeWidth="1.8"
                              points={poly}
                            />
                            {pts.map((p) => (
                              <circle
                                key={`${p.r.assessment_tid}-${p.r.qid}`}
                                cx={p.x}
                                cy={p.y}
                                r={p.r.is_baseline ? 4 : 3}
                                fill={
                                  p.r.is_baseline
                                    ? '#198754'
                                    : p.r.risk_score >= 65
                                      ? '#dc3545'
                                      : '#0d6efd'
                                }
                              >
                                <title>
                                  {p.r.assessment_tid} / {p.r.qid}: ریسک {p.r.risk_score}
                                  {p.r.is_baseline ? ' (Baseline حضوری)' : ''}
                                </title>
                              </circle>
                            ))}
                          </>
                        );
                      })}
                    </svg>
                  )}
                </div>
              )}
              {stylometryHistory.length > 0 && (
                <div className="table-responsive">
                  <table className="table table-sm table-hover align-middle mb-0">
                    <thead>
                      <tr>
                        <th>تکلیف</th>
                        <th>سوال</th>
                        <th>امتیاز ریسک</th>
                        <th>سبک نام‌گذاری</th>
                        <th>طول متغیر</th>
                        <th>PEP8</th>
                        <th>Drift</th>
                        <th>کامنت</th>
                        <th>Paste</th>
                        <th>ترمینال</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stylometryHistory.map((row) => (
                        <tr key={`${row.assessment_tid}-${row.qid}`}>
                          <td>
                            {row.assessment_title ?? row.assessment_tid}
                            {row.is_baseline && (
                              <Badge bg="success" className="ms-1">
                                حضوری
                              </Badge>
                            )}
                          </td>
                          <td>
                            <code>{row.qid}</code>
                          </td>
                          <td>
                            <Badge
                              bg={
                                row.risk_score >= 65
                                  ? 'danger'
                                  : row.risk_score >= 35
                                    ? 'warning'
                                    : 'success'
                              }
                              text={
                                row.risk_score >= 35 && row.risk_score < 65 ? 'dark' : undefined
                              }
                            >
                              {row.risk_score} / 100
                            </Badge>
                          </td>
                          <td>
                            <code>{row.stylometry_json.naming_style}</code>
                          </td>
                          <td>{row.stylometry_json.avg_var_len}</td>
                          <td>
                            {row.stylometry_json.pep8_spacing_ratio > 0
                              ? `${Math.round(row.stylometry_json.pep8_spacing_ratio * 100)}٪`
                              : '—'}
                          </td>
                          <td>
                            {row.drift_score >= 45 ? (
                              <Badge bg="warning" text="dark">
                                {row.drift_score}
                              </Badge>
                            ) : (
                              <span className="text-muted">{row.drift_score}</span>
                            )}
                          </td>
                          <td>
                            {row.stylometry_json.comment_lines}
                            {row.stylometry_json.comment_lang &&
                              row.stylometry_json.comment_lang !== 'none' && (
                                <span className="text-muted small ms-1">
                                  ({row.stylometry_json.comment_lang})
                                </span>
                              )}
                          </td>
                          <td>{row.total_pasted_chars}</td>
                          <td>{row.terminal_runs}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}

      <div className="card mb-4">
        <div className="card-header bg-primary text-white d-flex align-items-center justify-content-between">
          <h2 className="mb-0">رویدادهای ممیزی</h2>
        </div>
        <StudentAuditEventsTable events={auditEvents} />
      </div>
    </TimezoneContext>
  );
}

InstructorStudentDetail.displayName = 'InstructorStudentDetail';
