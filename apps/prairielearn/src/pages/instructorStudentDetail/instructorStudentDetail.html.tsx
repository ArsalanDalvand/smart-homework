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

      {stylometryHistory.length > 0 &&
        run(() => {
          const styles = new Set(
            stylometryHistory
              .map((r) => r.stylometry_json.naming_style)
              .filter((s) => s && s !== 'unknown'),
          );
          const varLens = stylometryHistory
            .map((r) => r.stylometry_json.avg_var_len)
            .filter((n) => n > 0);
          const varLenSpread =
            varLens.length >= 2 ? Math.max(...varLens) - Math.min(...varLens) : 0;
          const hasDrift = styles.size >= 2 || varLenSpread >= 4;

          return (
            <div className="card mb-4" dir="rtl">
              <div className="card-header bg-primary text-white d-flex align-items-center justify-content-between">
                <h2 className="mb-0">پروفایل سبک و اصالت کدنویسی (Stylometry)</h2>
                {hasDrift && (
                  <Badge bg="warning" text="dark">
                    هشدار تغییر ناگهانی سبک (Stylometry Drift)
                  </Badge>
                )}
              </div>
              <div className="table-responsive">
                <table className="table table-sm table-hover align-middle mb-0">
                  <thead>
                    <tr>
                      <th>تکلیف</th>
                      <th>سوال</th>
                      <th>امتیاز ریسک</th>
                      <th>سبک نام‌گذاری</th>
                      <th>میانگین طول متغیر</th>
                      <th>تعداد کامنت</th>
                      <th>کاراکتر Paste</th>
                      <th>اجرای ترمینال</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stylometryHistory.map((row) => (
                      <tr key={`${row.assessment_tid}-${row.qid}`}>
                        <td>{row.assessment_title ?? row.assessment_tid}</td>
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
                            text={row.risk_score >= 35 && row.risk_score < 65 ? 'dark' : undefined}
                          >
                            {row.risk_score} / 100
                          </Badge>
                        </td>
                        <td>
                          <code>{row.stylometry_json.naming_style}</code>
                        </td>
                        <td>{row.stylometry_json.avg_var_len}</td>
                        <td>{row.stylometry_json.comment_lines}</td>
                        <td>{row.total_pasted_chars}</td>
                        <td>{row.terminal_runs}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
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
