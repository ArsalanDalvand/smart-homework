import { useState } from 'react';
import { z } from 'zod';

import { EnrollmentStatusIcon } from '../../../components/EnrollmentStatusIcon.js';
import { FriendlyDate } from '../../../components/FriendlyDate.js';
import { StudentLabelBadge } from '../../../components/StudentLabelBadge.js';
import { StudentLabelDropdown } from '../../../components/StudentLabelDropdown.js';
import { setCookieClient } from '../../../lib/client/cookie.js';
import {
  StaffCourseInstanceSchema,
  StaffEnrollmentSchema,
  type StaffStudentLabel,
  StaffUserSchema,
} from '../../../lib/client/safe-db-types.js';
import { getCourseInstanceStudentLabelsUrl } from '../../../lib/client/url.js';
import type { createCourseInstanceTrpcClient } from '../../../trpc/courseInstance/client.js';

type StudentLabelsTrpcClient = ReturnType<typeof createCourseInstanceTrpcClient>;

export const UserDetailSchema = z.object({
  user: StaffUserSchema.nullable(),
  course_instance: StaffCourseInstanceSchema,
  enrollment: StaffEnrollmentSchema,
  role: z.enum(['None', 'Student', 'Staff']),
});

export type UserDetail = z.infer<typeof UserDetailSchema>;

const ROLE_LABELS: Record<UserDetail['role'], string> = {
  Staff: 'کادر آموزشی',
  Student: 'دانشجو',
  None: 'هیچ‌کدام',
};

export function OverviewCard({
  student,
  initialStudentLabels,
  initialAvailableStudentLabels,
  courseInstanceUrl,
  csrfToken,
  trpcClient,
  hasCourseInstancePermissionEdit,
  hasCoursePermissionEdit,
  hasModernPublishing,
}: {
  student: UserDetail;
  initialStudentLabels: StaffStudentLabel[];
  initialAvailableStudentLabels: StaffStudentLabel[];
  courseInstanceUrl: string;
  csrfToken: string;
  trpcClient: StudentLabelsTrpcClient;
  hasCourseInstancePermissionEdit: boolean;
  hasCoursePermissionEdit: boolean;
  hasModernPublishing: boolean;
}) {
  const { user, enrollment, role } = student;
  const [studentLabels, setStudentLabels] = useState(initialStudentLabels);
  const availableStudentLabels = initialAvailableStudentLabels;
  const [isLabelMutating, setIsLabelMutating] = useState(false);
  const canManageLabels = hasCoursePermissionEdit && hasCourseInstancePermissionEdit;
  const handleViewAsStudent = () => {
    if (!user) throw new Error('User is required');
    setCookieClient(['pl_requested_uid', 'pl2_requested_uid'], user.uid);
    setCookieClient(['pl_requested_data_changed', 'pl2_requested_data_changed'], 'true');
    window.location.href = `${courseInstanceUrl}/assessments`;
  };

  return (
    <div className="card mb-4">
      <div className="card-header bg-primary text-white d-flex align-items-center justify-content-between">
        <h1 className="mb-0">جزئیات</h1>
        {user && enrollment.status === 'joined' && (
          <button
            type="button"
            className="btn btn-sm btn-light d-flex flex-row align-items-center gap-1"
            onClick={handleViewAsStudent}
          >
            <i className="fas fa-user-graduate" aria-hidden="true" />
            <span>مشاهده با دید دانشجو</span>
          </button>
        )}
      </div>
      <div className="card-body">
        <div className="d-flex flex-column flex-md-row mb-2 mb-md-0 align-items-md-center justify-content-between">
          <h2 className="d-flex align-items-center">
            {user?.name ?? user?.uid ?? enrollment.pending_uid}
            {enrollment.status !== 'joined' && (
              <EnrollmentStatusIcon type="badge" className="ms-2 fs-6" status={enrollment.status} />
            )}
          </h2>
          {hasCourseInstancePermissionEdit && (
            <div className="d-flex gap-2 align-items-center">
              {user && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-warning d-flex flex-row align-items-center gap-1"
                  data-bs-toggle="modal"
                  data-bs-target="#resetPasswordModal"
                >
                  <i className="fas fa-key" aria-hidden="true" />
                  <span>تغییر رمز عبور</span>
                </button>
              )}
              {hasModernPublishing && (
                <>
                  {enrollment.status === 'joined' && (
                    <form method="POST">
                      <input type="hidden" name="__csrf_token" value={csrfToken} />
                      <input type="hidden" name="__action" value="block_student" />
                      <button
                        type="submit"
                        className="btn btn-sm btn-outline-danger d-flex flex-row align-items-center gap-1"
                      >
                        <i className="fas fa-user-slash" aria-hidden="true" />
                        <span>مسدود کردن دانشجو</span>
                      </button>
                    </form>
                  )}
                  {(enrollment.status === 'invited' || enrollment.status === 'rejected') && (
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary d-flex flex-row align-items-center gap-1"
                      data-bs-toggle="modal"
                      data-bs-target="#cancelInvitationModal"
                    >
                      <i className="fas fa-times" aria-hidden="true" />
                      <span>لغو دعوت‌نامه</span>
                    </button>
                  )}
                  {enrollment.status === 'left' && (
                    <form method="POST">
                      <input type="hidden" name="__csrf_token" value={csrfToken} />
                      <input type="hidden" name="__action" value="invite_student" />
                      <button
                        type="submit"
                        className="btn btn-sm btn-outline-primary d-flex flex-row align-items-center gap-1"
                      >
                        <i className="fas fa-user-plus" aria-hidden="true" />
                        <span>دعوت دانشجو</span>
                      </button>
                    </form>
                  )}
                  {enrollment.status === 'rejected' && (
                    <form method="POST">
                      <input type="hidden" name="__csrf_token" value={csrfToken} />
                      <input type="hidden" name="__action" value="invite_student" />
                      <button
                        type="submit"
                        className="btn btn-sm btn-outline-primary d-flex flex-row align-items-center gap-1"
                      >
                        <i className="fas fa-user-plus" aria-hidden="true" />
                        <span>دعوت مجدد دانشجو</span>
                      </button>
                    </form>
                  )}
                  {(enrollment.status === 'removed' || enrollment.status === 'blocked') && (
                    <form method="POST">
                      <input type="hidden" name="__csrf_token" value={csrfToken} />
                      <input type="hidden" name="__action" value="reenroll_student" />
                      <button
                        type="submit"
                        className="btn btn-sm btn-outline-primary d-flex flex-row align-items-center gap-1"
                      >
                        <i className="fas fa-user-plus" aria-hidden="true" />
                        <span>ثبت‌نام مجدد دانشجو</span>
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        {user ? (
          <>
            <div className="d-flex">
              <div className="fw-bold me-1">شناسه کاربری (UID):</div>
              {user.uid}
            </div>
            {user.uin && (
              <div className="d-flex">
                <div className="fw-bold me-1">شماره دانشجویی (UIN):</div> {user.uin}
              </div>
            )}
            <div className="d-flex">
              <div className="fw-bold me-1">نقش:</div> {ROLE_LABELS[role]}
            </div>
          </>
        ) : (
          <>
            <div className="d-flex">
              <div className="me-1">
                <i className="bi bi-exclamation-triangle" aria-hidden="true" /> در صورتی که دانشجو
                دعوت‌نامه را نپذیرفته باشد، اطلاعات کاربری در دسترس نیست.
              </div>
            </div>
          </>
        )}
        {enrollment.first_joined_at && (
          <div className="d-flex">
            <div className="fw-bold me-1">اولین عضویت:</div>
            <FriendlyDate date={enrollment.first_joined_at} />
          </div>
        )}

        <div className="mt-3">
          <div className="fw-bold mb-2">برچسب‌های دانشجو</div>
          <div className="d-flex flex-wrap align-items-center gap-2">
            {studentLabels.map((label) => (
              <StudentLabelBadge key={label.id} label={label}>
                {hasCourseInstancePermissionEdit && (
                  <button
                    type="button"
                    className="btn p-0 lh-1"
                    disabled={isLabelMutating}
                    aria-label={`حذف برچسب «${label.name}»`}
                    onClick={async () => {
                      setIsLabelMutating(true);
                      try {
                        await trpcClient.studentLabels.batchRemove.mutate({
                          enrollmentIds: [enrollment.id],
                          labelId: label.id,
                        });
                        setStudentLabels((prev) => prev.filter((l) => l.id !== label.id));
                      } finally {
                        setIsLabelMutating(false);
                      }
                    }}
                  >
                    <i className="bi bi-x text-danger" aria-hidden="true" />
                  </button>
                )}
              </StudentLabelBadge>
            ))}
            {studentLabels.length === 0 && availableStudentLabels.length === 0 && (
              <span className="text-muted fst-italic">
                هیچ برچسبی تنظیم نشده است.{' '}
                {canManageLabels && (
                  <a href={getCourseInstanceStudentLabelsUrl(student.course_instance.id)}>
                    مدیریت برچسب‌ها
                  </a>
                )}
              </span>
            )}
            {studentLabels.length === 0 && availableStudentLabels.length > 0 && (
              <span className="text-muted fst-italic">بدون برچسب</span>
            )}
            {hasCourseInstancePermissionEdit && availableStudentLabels.length > 0 && (
              <StudentLabelDropdown
                labels={availableStudentLabels}
                selectedIds={new Set(studentLabels.map((sl) => sl.id))}
                disabled={isLabelMutating}
                footer={
                  <a
                    className="dropdown-item"
                    href={getCourseInstanceStudentLabelsUrl(student.course_instance.id)}
                  >
                    <i className="bi bi-gear me-1" aria-hidden="true" />
                    {canManageLabels ? 'مدیریت برچسب‌ها' : 'مشاهده برچسب‌ها'}
                  </a>
                }
                onToggle={async (label) => {
                  const isSelected = studentLabels.some((sl) => sl.id === label.id);
                  setIsLabelMutating(true);
                  try {
                    if (isSelected) {
                      await trpcClient.studentLabels.batchRemove.mutate({
                        enrollmentIds: [enrollment.id],
                        labelId: label.id,
                      });
                      setStudentLabels((prev) => prev.filter((l) => l.id !== label.id));
                    } else {
                      await trpcClient.studentLabels.batchAdd.mutate({
                        enrollmentIds: [enrollment.id],
                        labelId: label.id,
                      });
                      setStudentLabels((prev) => [...prev, label]);
                    }
                  } finally {
                    setIsLabelMutating(false);
                  }
                }}
              />
            )}
          </div>
        </div>
      </div>

      <div
        className="modal fade"
        id="cancelInvitationModal"
        tabIndex={-1}
        role="dialog"
        aria-labelledby="cancelInvitationModalLabel"
      >
        <div className="modal-dialog" role="document">
          <div className="modal-content">
            <div className="modal-header">
              <h2 className="modal-title h4" id="cancelInvitationModalLabel">
                تأیید لغو دعوت‌نامه
              </h2>
              <button
                type="button"
                className="btn-close"
                data-bs-dismiss="modal"
                aria-label="بستن"
              />
            </div>
            <div className="modal-body">
              <p>
                این دانشجو دیگر در درس شما نمایش داده نخواهد شد و تمام پیشرفت‌های او در آزمون‌ها از
                بین خواهد رفت.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" data-bs-dismiss="modal">
                انصراف
              </button>
              <form method="POST" className="d-inline">
                <input type="hidden" name="__csrf_token" value={csrfToken} />
                <input type="hidden" name="__action" value="cancel_invitation" />
                <button type="submit" className="btn btn-danger">
                  لغو دعوت‌نامه
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>

      {user && (
        <div
          className="modal fade"
          id="resetPasswordModal"
          tabIndex={-1}
          role="dialog"
          aria-labelledby="resetPasswordModalLabel"
        >
          <div className="modal-dialog" role="document">
            <div className="modal-content">
              <form method="POST">
                <input type="hidden" name="__csrf_token" value={csrfToken} />
                <input type="hidden" name="__action" value="reset_password" />
                <div className="modal-header">
                  <h2 className="modal-title h4" id="resetPasswordModalLabel">
                    تغییر رمز عبور دانشجو
                  </h2>
                  <button
                    type="button"
                    className="btn-close"
                    data-bs-dismiss="modal"
                    aria-label="بستن"
                  />
                </div>
                <div className="modal-body">
                  <p>
                    تغییر رمز عبور برای <strong>{user.name ?? user.uid}</strong> ({user.uid})
                  </p>
                  <div className="mb-3">
                    <label className="form-label" htmlFor="new_password">
                      رمز عبور جدید:
                    </label>
                    <input
                      type="text"
                      className="form-control font-monospace"
                      id="new_password"
                      name="new_password"
                      minLength={6}
                      placeholder="حداقل ۶ کاراکتر"
                      required
                    />
                  </div>
                  {user.uin && (
                    <div className="mb-3">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-secondary"
                        onClick={() => {
                          const input = document.getElementById(
                            'new_password',
                          ) as HTMLInputElement | null;
                          if (input && user.uin) {
                            input.value = user.uin;
                          }
                        }}
                      >
                        تنظیم به شماره دانشجویی ({user.uin})
                      </button>
                    </div>
                  )}
                  <div className="text-muted small">
                    رمز عبور بلافاصله تغییر کرده و دانشجو می‌تواند با این رمز وارد سامانه شود.
                  </div>
                </div>
                <div className="modal-footer">
                  <button type="button" className="btn btn-secondary" data-bs-dismiss="modal">
                    انصراف
                  </button>
                  <button type="submit" className="btn btn-primary">
                    ثبت رمز جدید
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
