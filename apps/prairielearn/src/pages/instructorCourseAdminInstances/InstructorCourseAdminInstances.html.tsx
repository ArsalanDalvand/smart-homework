import { QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from 'react-bootstrap';

import { QueryClientProviderDebug } from '@prairielearn/trpc/react';
import { OverlayTrigger } from '@prairielearn/ui';

import { FriendlyDate } from '../../components/FriendlyDate.js';
import { SyncProblemButton } from '../../components/SyncProblemButton.js';
import type { StaffCourse } from '../../lib/client/safe-db-types.js';

import { CreateCourseInstanceModal } from './components/CreateCourseInstanceModal.js';
import { EmptyState } from './components/EmptyState.js';
import type { InstructorCourseAdminInstanceRow } from './instructorCourseAdminInstances.shared.js';

const accessRuleRecommendation = (
  <p className="mt-2 mb-0 small text-muted">
    قوانین دسترسی قدیمی منسوخ شده‌اند. پیشنهاد می‌شود از سیستم جدید انتشار دوره‌ها استفاده نمایید. جهت
    کسب اطلاعات بیشتر، مستندات سامانه را مطالعه فرمایید.
  </p>
);

const popoverStartDateBody = (
  <>
    <p className="mb-0">
      این تاریخ، اولین <code>startDate</code> تعریف‌شده در قوانین دسترسی دوره است. دوره‌ها بر اساس این
      تاریخ از جدیدترین به قدیمی‌ترین مرتب می‌شوند.
    </p>
    {accessRuleRecommendation}
  </>
);

const popoverEndDateBody = (
  <>
    <p className="mb-0">
      این تاریخ، آخرین <code>endDate</code> تعریف‌شده در قوانین دسترسی دوره است. در صورت یکسان بودن
      تاریخ شروع، دوره‌ها بر اساس این تاریخ مرتب می‌شوند.
    </p>
    {accessRuleRecommendation}
  </>
);

interface InstructorCourseAdminInstancesInnerProps {
  courseInstances: InstructorCourseAdminInstanceRow[];
  course: StaffCourse;
  canEditCourse: boolean;
  needToSync: boolean;
  csrfToken: string;
  urlPrefix: string;
  isAdministrator: boolean;
}

function InstructorCourseAdminInstancesInner({
  courseInstances,
  course,
  canEditCourse,
  needToSync,
  csrfToken,
  urlPrefix,
  isAdministrator,
}: InstructorCourseAdminInstancesInnerProps) {
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [search, setSearch] = useState('');
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visibleInstances = courseInstances.filter((row) =>
    `${row.long_name} ${row.short_name}`.toLocaleLowerCase().includes(normalizedSearch),
  );

  const canCreateInstances = canEditCourse && !course.example_course && !needToSync;

  return (
    <>
      <CreateCourseInstanceModal
        show={showCreateModal}
        course={course}
        csrfToken={csrfToken}
        isAdministrator={isAdministrator}
        onHide={() => setShowCreateModal(false)}
      />

      <section className="sh-staff-instances" aria-labelledby="course-instances-title">
        <header className="sh-staff-instances-header">
          <div>
            <div className="sh-staff-course-name">{course.title}</div>
            <h1 id="course-instances-title">ترم‌ها و دوره‌های ارائه</h1>
            <p className="mb-0">دورهٔ موردنظر را برای مدیریت تکالیف، دانشجویان و نمره‌ها باز کنید.</p>
          </div>
          {courseInstances.length > 0 && canCreateInstances && (
            <Button variant="primary" type="button" onClick={() => setShowCreateModal(true)}>
              <i className="fa fa-plus me-1" aria-hidden="true" />
              <span>افزودن دوره جدید</span>
            </Button>
          )}
        </header>
        <div className="card mb-4 sh-staff-instances-card">
          {courseInstances.length > 0 && (
            <div className="sh-staff-instances-toolbar">
              <div className="sh-staff-instance-search">
                <label htmlFor="course-instance-search" className="visually-hidden">
                  جست‌وجوی ترم یا دوره
                </label>
                <i className="bi bi-search" aria-hidden="true" />
                <input
                  id="course-instance-search"
                  type="search"
                  className="form-control"
                  placeholder="جست‌وجوی عنوان یا کد ترم…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <span className="text-muted small" role="status">
                {visibleInstances.length.toLocaleString('fa-IR')} دوره از{' '}
                {courseInstances.length.toLocaleString('fa-IR')} دوره
              </span>
            </div>
          )}
          {courseInstances.length > 0 ? (
            <div className="table-responsive">
              <table
                className="table table-hover mb-0 sh-staff-instances-table"
                aria-label="ترم‌ها و دوره‌های ارائه شده"
              >
                <thead>
                  <tr>
                    <th>عنوان کامل دوره / ترم</th>
                    <th>نام اختصاری (کد ترم)</th>
                    <th>تاریخ شروع</th>
                    <th>تاریخ پایان</th>
                    <th>تعداد فراگیران</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleInstances.map((row) => {
                    const isLegacyStartDate =
                      row.publishing_start_date == null && row.start_date !== null;
                    const isLegacyEndDate =
                      row.publishing_end_date == null && row.end_date !== null;
                    const startDate = row.publishing_start_date ?? row.start_date;
                    const endDate = row.publishing_end_date ?? row.end_date;
                    return (
                      <tr key={row.id}>
                        <td className="align-middle">
                          {row.sync_errors ? (
                            <SyncProblemButton type="error" output={row.sync_errors} />
                          ) : row.sync_warnings ? (
                            <SyncProblemButton type="warning" output={row.sync_warnings} />
                          ) : null}
                          <a
                            className="sh-staff-instance-link"
                            href={`/pl/course_instance/${row.id}/instructor/instance_admin`}
                          >
                            {row.long_name}
                          </a>
                        </td>
                        <td className="align-middle font-monospace" dir="ltr">
                          {row.short_name}
                        </td>
                        <td className="align-middle">
                          {startDate ? (
                            <FriendlyDate date={startDate} timezone={row.display_timezone} />
                          ) : (
                            '—'
                          )}
                          {isLegacyStartDate ? (
                            <OverlayTrigger
                              placement="bottom"
                              trigger="click"
                              popover={{
                                props: {
                                  id: `popover-start-date-${row.id}`,
                                },
                                header: 'اولین تاریخ دسترسی',
                                body: popoverStartDateBody,
                              }}
                              rootClose
                            >
                              <Button
                                variant="ghost"
                                className="btn-xs ms-1"
                                aria-label="اطلاعات درباره تاریخ شروع"
                              >
                                <i className="far fa-question-circle" aria-hidden="true" />
                              </Button>
                            </OverlayTrigger>
                          ) : null}
                        </td>
                        <td className="align-middle">
                          {endDate ? (
                            <FriendlyDate date={endDate} timezone={row.display_timezone} />
                          ) : (
                            '—'
                          )}
                          {isLegacyEndDate ? (
                            <OverlayTrigger
                              placement="bottom"
                              trigger="click"
                              popover={{
                                props: {
                                  id: `popover-end-date-${row.id}`,
                                },
                                header: 'آخرین تاریخ دسترسی',
                                body: popoverEndDateBody,
                              }}
                              rootClose
                            >
                              <Button
                                variant="ghost"
                                className="btn-xs ms-1"
                                aria-label="اطلاعات درباره تاریخ پایان"
                              >
                                <i className="far fa-question-circle" aria-hidden="true" />
                              </Button>
                            </OverlayTrigger>
                          ) : null}
                        </td>
                        <td className="align-middle">
                          <span className="sh-staff-enrollment-count">
                            {row.enrollment_count.toLocaleString('fa-IR')}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {visibleInstances.length === 0 && (
                    <tr>
                      <td colSpan={5} className="text-center py-5">
                        <p className="fw-bold">دوره‌ای با این عنوان یا کد پیدا نشد.</p>
                        <Button variant="outline-primary" onClick={() => setSearch('')}>
                          پاک کردن جست‌وجو
                        </Button>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              courseExample={course.example_course}
              canEditCourse={canEditCourse}
              needToSync={needToSync}
              urlPrefix={urlPrefix}
              onCreateClick={() => setShowCreateModal(true)}
            />
          )}
        </div>
      </section>
    </>
  );
}

export function InstructorCourseAdminInstances({
  ...props
}: InstructorCourseAdminInstancesInnerProps) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProviderDebug client={queryClient}>
      <InstructorCourseAdminInstancesInner {...props} />
    </QueryClientProviderDebug>
  );
}
InstructorCourseAdminInstances.displayName = 'InstructorCourseAdminInstances';
