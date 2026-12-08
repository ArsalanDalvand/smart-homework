import { Hydrate } from '@prairielearn/react/server';

import { uiStrings } from '../../lib/branding.js';
import { type StaffInstitution } from '../../lib/client/safe-db-types.js';
import { type NewsItem } from '../../lib/db-types.js';

import { HomeCards } from './components/HomeCards.js';
import { NewsAlert } from './components/NewsAlert.js';
import type { InstructorHomePageCourse, StudentHomePageCourse } from './home.types.js';

export function Home({
  canAddCourses,
  csrfToken,
  instructorCourses,
  studentCourses,
  adminInstitutions,
  urlPrefix,
  isDevMode,
  search,
  unreadNewsItems,
  blogUrl,
  now,
}: {
  canAddCourses: boolean;
  csrfToken: string;
  instructorCourses: InstructorHomePageCourse[];
  studentCourses: StudentHomePageCourse[];
  adminInstitutions: StaffInstitution[];
  urlPrefix: string;
  isDevMode: boolean;
  search: string;
  unreadNewsItems: NewsItem[];
  blogUrl: string | null;
  now: Date;
}) {
  return (
    <div
      className="sh-home pt-4 mx-auto"
      style={{ maxWidth: 1120, fontFamily: 'var(--font-persian)' }}
    >
      <header className="sh-home-header mb-4">
        <h1 className="h3 fw-bold mb-2">درس‌ها و دوره‌های من</h1>
        <p className="text-muted mb-0">
          درس خود را انتخاب کنید؛ تمرین‌ها، سؤال‌ها و نمره‌ها از همین‌جا در دسترس‌اند.
        </p>
        <div className="sh-home-summary" aria-label="خلاصه دسترسی‌های شما">
          {instructorCourses.length > 0 && (
            <span>
              <i className="bi bi-person-workspace" aria-hidden="true" />{' '}
              {instructorCourses.length.toLocaleString('fa-IR')} درس تحت مدیریت
            </span>
          )}
          <span>
            <i className="bi bi-journal-bookmark" aria-hidden="true" />{' '}
            {studentCourses.length.toLocaleString('fa-IR')} دوره دانشجویی
          </span>
        </div>
      </header>
      <DevModeCard isDevMode={isDevMode} />
      <AdminInstitutionsCard adminInstitutions={adminInstitutions} />
      <NewsAlert newsItems={unreadNewsItems} csrfToken={csrfToken} blogUrl={blogUrl} now={now} />
      <InstructorCoursesCard instructorCourses={instructorCourses} urlPrefix={urlPrefix} />
      <Hydrate>
        <HomeCards
          studentCourses={studentCourses}
          hasInstructorCourses={instructorCourses.length > 0}
          canAddCourses={canAddCourses}
          csrfToken={csrfToken}
          urlPrefix={urlPrefix}
          isDevMode={isDevMode}
          search={search}
        />
      </Hydrate>
    </div>
  );
}

function DevModeCard({ isDevMode }: { isDevMode: boolean }) {
  if (!isDevMode) return null;

  return (
    <details className="alert alert-info mb-4">
      <summary className="fw-bold">{uiStrings.home.devModeTitle}</summary>
      <div className="mt-3">
        <p>{uiStrings.home.devModeNotice}</p>
        <p className="mb-0 text-muted">{uiStrings.home.devModeHint}</p>
      </div>
    </details>
  );
}

interface AdminInstitutionsCardProps {
  adminInstitutions: StaffInstitution[];
}

function AdminInstitutionsCard({ adminInstitutions }: AdminInstitutionsCardProps) {
  if (adminInstitutions.length === 0) return null;

  return (
    <div className="card mb-4" style={{ fontFamily: 'var(--font-persian)' }}>
      <div className="card-header bg-primary text-white">
        <h2>{uiStrings.home.adminInstitutionsTitle}</h2>
      </div>
      <ul className="list-group list-group-flush">
        {adminInstitutions.map((institution) => (
          <li key={institution.id} className="list-group-item">
            <a href={`/pl/institution/${institution.id}/admin/courses`}>
              {institution.short_name}: {institution.long_name}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface InstructorCoursesCardProps {
  instructorCourses: InstructorHomePageCourse[];
  urlPrefix: string;
}

function InstructorCoursesCard({ instructorCourses, urlPrefix }: InstructorCoursesCardProps) {
  if (instructorCourses.length === 0) return null;

  return (
    <div className="card mb-4" style={{ fontFamily: 'var(--font-persian)' }}>
      <div className="card-header bg-primary text-white d-flex align-items-center">
        <h2>{uiStrings.home.instructorCoursesTitle}</h2>
        <a
          href={`${urlPrefix}/request_course`}
          aria-label={uiStrings.nav.requestCourse}
          className="btn btn-light btn-sm ms-auto d-inline-flex align-items-center gap-1 shadow-xs"
        >
          <i className="bi bi-plus-circle" aria-hidden="true" />
          <span className="d-none d-sm-inline">{uiStrings.nav.requestCourse}</span>
        </a>
      </div>

      <ul className="sh-home-course-list list-unstyled mb-0">
        {instructorCourses.map((course) => (
          <li key={course.id} className="sh-home-course">
            <div className="sh-home-course-heading">
              <span className="sh-course-symbol" aria-hidden="true">
                <i className="bi bi-journal-code" />
              </span>
              <div>
                <span className="sh-course-code" dir="auto">
                  {course.short_name}
                </span>
                <h3 className="h6 mb-0">
                  {course.can_open_course ? (
                    <a href={`${urlPrefix}/course/${course.id}`}>{course.title}</a>
                  ) : (
                    course.title
                  )}
                </h3>
              </div>
              {course.can_open_course && (
                <a
                  className="sh-course-bank-link"
                  href={`${urlPrefix}/course/${course.id}/course_admin/questions`}
                >
                  <i className="bi bi-collection" aria-hidden="true" /> بانک سؤال
                </a>
              )}
            </div>
            <div className="sh-home-course-terms">
              <span className="text-muted small">دوره‌های ارائه</span>
              <CourseInstanceList
                courseInstances={course.course_instances.filter((ci) => !ci.expired)}
                urlPrefix={urlPrefix}
              />
              {course.course_instances.some((ci) => ci.expired) && (
                <details>
                  <summary className="text-muted small">{uiStrings.home.pastTerms}</summary>
                  <CourseInstanceList
                    courseInstances={course.course_instances.filter((ci) => ci.expired)}
                    urlPrefix={urlPrefix}
                  />
                </details>
              )}
              {course.course_instances.length === 0 && (
                <span className="text-muted small">هنوز دوره‌ای ارائه نشده است.</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface CourseInstanceListProps {
  courseInstances: InstructorHomePageCourse['course_instances'];
  urlPrefix: string;
}

function CourseInstanceList({ courseInstances, urlPrefix }: CourseInstanceListProps) {
  return (
    <div className="d-flex flex-wrap gap-2 my-1">
      {courseInstances.map((courseInstance) => (
        <a
          key={courseInstance.id}
          className="btn btn-outline-primary btn-sm"
          href={`${urlPrefix}/course_instance/${courseInstance.id}/instructor`}
        >
          {courseInstance.long_name}
        </a>
      ))}
    </div>
  );
}
