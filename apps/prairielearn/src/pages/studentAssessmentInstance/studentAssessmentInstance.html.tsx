import { EncodedData } from '@prairielearn/browser-utils';
import { html, unsafeHtml } from '@prairielearn/html';
import { run } from '@prairielearn/run';

import {
  RegenerateInstanceAlert,
  RegenerateInstanceModal,
} from '../../components/AssessmentRegenerate.js';
import { GroupWorkInfoContainer } from '../../components/GroupWorkInfoContainer.js';
import { InstructorInfoPanel } from '../../components/InstructorInfoPanel.js';
import { Modal } from '../../components/Modal.js';
import { PageLayout } from '../../components/PageLayout.js';
import { PersonalNotesPanel } from '../../components/PersonalNotesPanel.js';
import { ScorebarHtml } from '../../components/Scorebar.js';
import {
  StudentAccessRulesSchedule,
  StudentAccessTimelineSchedule,
  formatStudentCreditDisplay,
} from '../../components/StudentAccessSchedules.js';
import { StudentDeadlineRadar } from '../../components/StudentDeadlineRadar.js';
import { TimeLimitExpiredModal } from '../../components/TimeLimitExpiredModal.js';
import type { AssessmentInstanceAuthzResult } from '../../lib/assessment-access-control/authz-result.js';
import { assetPath, compiledScriptTag } from '../../lib/assets.js';
import { getInstanceQuestionUrl } from '../../lib/client/url.js';
import { type Assessment, type AssessmentInstance, type GroupConfig } from '../../lib/db-types.js';
import { formatPoints } from '../../lib/format.js';
import { type GroupInfo, getRoleNamesForUser } from '../../lib/groups.shared.js';
import { toPersianDigits } from '../../lib/jalali.js';
import type { ResLocalsForPage } from '../../lib/res-locals.js';
import type { QuestionClassStat } from '../../lib/student-engagement.js';
import type { FirstBloodOwner, NextUnlockHint } from '../../lib/student-gamification.js';
import type { QuestionEfficiencyCrowns } from '../../lib/submission-efficiency.js';

import { ExamFooterContent } from './components/ExamFooterContent.js';
import { QuestionTableBody } from './components/QuestionTableBody.js';
import type { InstanceQuestionRow } from './studentAssessmentInstance.types.js';

export function StudentAssessmentInstance({
  instance_question_rows,
  showTimeLimitExpiredModal,
  groupConfig,
  groupInfo,
  userCanAssignRoles,
  userCanDeleteAssessmentInstance,
  questionStatsMap = null,
  showDeadlineRadar = false,
  oneshotAqIds = [],
  firstBloodAqIds = [],
  firstBloodByAqId = null,
  crownsByAqId = null,
  nextUnlock = null,
  showFirstBloodHunt = false,
  resLocals,
}: {
  instance_question_rows: InstanceQuestionRow[];
  showTimeLimitExpiredModal: boolean;
  userCanDeleteAssessmentInstance: boolean;
  questionStatsMap?: Map<string, QuestionClassStat> | null;
  showDeadlineRadar?: boolean;
  oneshotAqIds?: string[];
  firstBloodAqIds?: string[];
  firstBloodByAqId?: Record<string, FirstBloodOwner> | null;
  crownsByAqId?: Record<string, QuestionEfficiencyCrowns> | null;
  nextUnlock?: NextUnlockHint | null;
  showFirstBloodHunt?: boolean;
  resLocals: ResLocalsForPage<'assessment-instance'> & {
    has_manual_grading_question: boolean;
    has_auto_grading_question: boolean;
    assessment_text_templated: string | null;
  };
} & (
  | {
      groupConfig: GroupConfig;
      groupInfo: GroupInfo;
      userCanAssignRoles: boolean;
    }
  | {
      groupConfig?: undefined;
      groupInfo?: undefined;
      userCanAssignRoles?: undefined;
    }
)) {
  let savedAnswers = 0;
  let suspendedSavedAnswers = 0;

  // Check for mixed real-time grading scenarios
  const someQuestionsAllowRealTimeGrading = instance_question_rows.some(
    (row) => row.assessment_question.allow_real_time_grading,
  );
  const someQuestionsForbidRealTimeGrading = instance_question_rows.some(
    // Note that this currently picks up `null`. In the future,
    // `assessment_questions.allow_real_time_grading` will have a `NOT NULL`
    // constraint. Once that happens, this will be totally safe.
    (row) => !row.assessment_question.allow_real_time_grading,
  );

  instance_question_rows.forEach((row) => {
    if (row.instance_question.status === 'saved') {
      if (row.allowGradeLeftMs > 0) {
        suspendedSavedAnswers++;
      } else if (
        (row.assessment_question.max_auto_points || !row.assessment_question.max_manual_points) &&
        row.assessment_question.allow_real_time_grading
      ) {
        // Note that we exclude questions that are not auto-graded from the count.
        // This count is used to determine whether the "Grade N saved answers"
        // button should be enabled, and clicking that button won't do any good for
        // manually-graded questions. We also exclude questions that don't allow
        // real-time grading.
        savedAnswers++;
      }
    }
  });

  // Keep this in sync with the `InstanceQuestionTableHeader` function below.
  const zoneTitleColspan = run(() => {
    const trailingColumnsCount =
      resLocals.assessment.type === 'Exam'
        ? resLocals.has_auto_grading_question && someQuestionsAllowRealTimeGrading
          ? 2
          : resLocals.has_auto_grading_question && resLocals.has_manual_grading_question
            ? 3
            : 1
        : (resLocals.has_auto_grading_question ? 2 : 0) + 1;

    return resLocals.assessment.type === 'Exam'
      ? resLocals.has_auto_grading_question &&
        resLocals.has_manual_grading_question &&
        someQuestionsAllowRealTimeGrading
        ? 6
        : 2 + trailingColumnsCount
      : resLocals.has_auto_grading_question && resLocals.has_manual_grading_question
        ? 6
        : 1 + trailingColumnsCount;
  });

  const userGroupRoles = groupInfo
    ? getRoleNamesForUser(groupInfo, resLocals.authz_data.user).join(', ')
    : null;
  const showExamFooterContent =
    resLocals.assessment.type === 'Exam' &&
    resLocals.assessment_instance.open &&
    resLocals.authz_result.active;
  const showUnauthorizedEditWarning = !resLocals.authz_result.authorized_edit;
  const showCardFooter = showExamFooterContent || showUnauthorizedEditWarning;

  const firstUncrossedLockpointZoneNumber = instance_question_rows
    .filter((row) => row.start_new_zone && row.zone.lockpoint && !row.lockpoint_crossed)
    .map((row) => row.zone.number)
    .sort((a, b) => a - b)[0];

  // Check whether an unmet advanceScorePerc in a prior zone should block
  // crossing this lockpoint. We check for blocked_sequence in prior zones,
  // but also the first question of the lockpoint zone itself: when
  // advanceScorePerc is on the last question of the preceding zone, the
  // blocked_sequence state propagates into the lockpoint zone's first
  // question via the question_order window function.
  const hasUnmetAdvanceScorePercBeforeLockpoint = (zoneNumber: number) =>
    instance_question_rows.some(
      (row) =>
        row.question_access_mode === 'blocked_sequence' &&
        (row.zone.number < zoneNumber || (row.zone.number === zoneNumber && row.start_new_zone)),
    );

  function isLockpointCrossable(row: InstanceQuestionRow): boolean {
    return (
      !!resLocals.assessment_instance.open &&
      resLocals.authz_result.active &&
      resLocals.authz_result.authorized_edit &&
      row.zone.lockpoint &&
      !row.lockpoint_crossed &&
      row.zone.number === firstUncrossedLockpointZoneNumber &&
      !hasUnmetAdvanceScorePercBeforeLockpoint(row.zone.number)
    );
  }

  const crossableLockpointRows = instance_question_rows.filter(
    (row) =>
      row.start_new_zone &&
      row.zone.lockpoint &&
      !row.lockpoint_crossed &&
      isLockpointCrossable(row),
  );

  const oneshotAqSet = new Set(oneshotAqIds);
  const firstBloodAqSet = new Set(firstBloodAqIds);
  const totalQuestionCount = instance_question_rows.length;
  const solvedQuestionCount = instance_question_rows.filter(
    (row) =>
      (row.instance_question.highest_submission_score ?? 0) >= 0.9999 ||
      (row.instance_question.score_perc ?? 0) >= 99.99,
  ).length;
  const firstUnsolvedRow =
    resLocals.assessment_instance.open && resLocals.authz_result.active
      ? instance_question_rows.find(
          (row) =>
            row.question_access_mode !== 'blocked_sequence' &&
            row.question_access_mode !== 'blocked_lockpoint' &&
            (row.group_role_permissions?.can_view ?? true) &&
            (row.instance_question.highest_submission_score ?? 0) < 0.9999 &&
            (row.instance_question.score_perc ?? 0) < 99.99,
        )
      : undefined;

  return PageLayout({
    resLocals,
    pageTitle: '', // Calculated automatically
    navContext: {
      type: 'student',
      page: 'assessment_instance',
    },
    headContent: html`
      <link href="${assetPath('stylesheets/student-engagement.css')}" rel="stylesheet" />
      ${
        showDeadlineRadar
          ? html`<script
              defer
              src="${assetPath('javascripts/student-deadline-radar.js')}"
            ></script>`
          : ''
      }
      ${
        resLocals.assessment.type === 'Exam'
          ? html`${compiledScriptTag('examTimeLimitCountdown.ts')}
            ${EncodedData(
              {
                serverRemainingMS: resLocals.assessment_instance_remaining_ms,
                serverTimeLimitMS: resLocals.assessment_instance_time_limit_ms,
                serverUpdateURL: `${resLocals.urlPrefix}/assessment_instance/${resLocals.assessment_instance.id}/time_remaining`,
                canTriggerFinish: resLocals.authz_result.authorized_edit,
                showsTimeoutWarning: true,
                reloadOnFail: true,
                csrfToken: resLocals.__csrf_token,
              },
              'time-limit-data',
            )}`
          : ''
      }
    `,
    preContent: html`
      ${
        resLocals.assessment.type === 'Exam' && resLocals.authz_result.authorized_edit
          ? ConfirmFinishModal({
              instance_question_rows,
              csrfToken: resLocals.__csrf_token,
            })
          : ''
      }
      ${crossableLockpointRows.map((row) =>
        Modal({
          id: `crossLockpointModal-${row.zone.id}`,
          title: 'Proceed to next questions?',
          body: html`
            <p>
              After proceeding, you will not be able to submit answers to previous questions. You
              can still review your previous submissions.
            </p>
            ${
              groupConfig != null
                ? html`
                    <p class="fw-bold">
                      This will affect all group members. No one in your group will be able to
                      submit answers to previous questions.
                    </p>
                  `
                : ''
            }
            <div class="form-check">
              <input
                class="form-check-input"
                type="checkbox"
                id="lockpoint-confirm-${row.zone.id}"
                onchange="document.getElementById('lockpoint-submit-${
                  row.zone.id
                }').disabled = !this.checked"
              />
              <label class="form-check-label" for="lockpoint-confirm-${row.zone.id}">
                I understand that I will not be able to submit answers to previous questions
              </label>
            </div>
          `,
          footer: html`
            <input type="hidden" name="__csrf_token" value="${resLocals.__csrf_token}" />
            <input type="hidden" name="zone_id" value="${row.zone.id}" />
            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancel</button>
            <button
              id="lockpoint-submit-${row.zone.id}"
              type="submit"
              name="__action"
              value="cross_lockpoint"
              class="btn btn-warning"
              disabled
            >
              Confirm
            </button>
          `,
        }),
      )}
      ${showTimeLimitExpiredModal ? TimeLimitExpiredModal({ showAutomatically: true }) : ''}
      ${
        userCanDeleteAssessmentInstance
          ? RegenerateInstanceModal({ csrfToken: resLocals.__csrf_token })
          : ''
      }
    `,
    content: html`
      ${userCanDeleteAssessmentInstance ? RegenerateInstanceAlert() : ''}
      <div class="card mb-4">
        <div
          class="card-header bg-primary text-white sh-hero-header d-flex flex-wrap align-items-center justify-content-between gap-2"
        >
          <div class="d-flex align-items-center gap-2">
            <h1>
              ${resLocals.assessment_set.abbreviation}${resLocals.assessment.number}:
              ${resLocals.assessment.title}
            </h1>
            ${resLocals.assessment.team_work ? html`<i class="fas fa-users" aria-hidden="true"></i>` : ''}
          </div>
          <div class="d-flex align-items-center gap-2">
            ${
              totalQuestionCount > 0
                ? html`
                    <span class="badge bg-body-tertiary text-body border sh-tabular">
                      ${toPersianDigits(solvedQuestionCount)} از
                      ${toPersianDigits(totalQuestionCount)} سوال کامل
                    </span>
                  `
                : ''
            }
            ${
              firstUnsolvedRow
                ? html`
                    <a
                      href="${getInstanceQuestionUrl({
                        courseInstanceId: resLocals.course_instance.id,
                        instanceQuestionId: firstUnsolvedRow.instance_question.id,
                      })}"
                      class="btn btn-primary btn-sm"
                    >
                      <span>ادامه از سوال ${firstUnsolvedRow.question_number}</span>
                      <i class="bi bi-arrow-left ms-1" aria-hidden="true"></i>
                    </a>
                  `
                : ''
            }
          </div>
        </div>

        <div class="card-body">
          ${RealTimeGradingInformationAlert({
            instance_question_rows,
            assessment_instance: resLocals.assessment_instance,
          })}
          <div class="row align-items-center">
            ${
              run(() => {
                const allQuestionsDisabled = instance_question_rows.every(
                  (row) => !row.assessment_question.allow_real_time_grading,
                );
                return allQuestionsDisabled && resLocals.assessment_instance.open;
              })
                ? html`
                    <div class="col-md-3 col-sm-12">
                      مجموع نمرات: ${formatPoints(resLocals.assessment_instance.max_points)}
                      ${
                        resLocals.assessment_instance.max_bonus_points
                          ? html`
                              <br />
                              (${resLocals.assessment_instance.max_bonus_points} نمره بونوس امتیازی)
                            `
                          : ''
                      }
                    </div>
                    <div class="col-md-9 col-sm-12">
                      ${AssessmentStatus({
                        assessment: resLocals.assessment,
                        assessment_instance: resLocals.assessment_instance,
                        displayTimezone: resLocals.course_instance.display_timezone,
                        authz_result: resLocals.authz_result,
                      })}
                    </div>
                  `
                : html`
                    <div class="col-md-3 col-sm-6">
                      نمره کسب‌شده:
                      <strong class="sh-tabular">
                        ${toPersianDigits(formatPoints(resLocals.assessment_instance.points))}
                      </strong>
                      از
                      <span class="sh-tabular">
                        ${toPersianDigits(formatPoints(resLocals.assessment_instance.max_points))}
                      </span>
                      ${
                        resLocals.assessment_instance.max_bonus_points
                          ? html`
                              <br />
                              <span class="small text-body-secondary sh-tabular">
                                (${toPersianDigits(resLocals.assessment_instance.max_bonus_points)}
                                نمره بونوس)
                              </span>
                            `
                          : ''
                      }
                    </div>
                    <div class="col-md-3 col-sm-6">
                      ${ScorebarHtml(resLocals.assessment_instance.score_perc)}
                    </div>
                    <div class="col-md-6 col-sm-12">
                      ${AssessmentStatus({
                        assessment: resLocals.assessment,
                        assessment_instance: resLocals.assessment_instance,
                        displayTimezone: resLocals.course_instance.display_timezone,
                        authz_result: resLocals.authz_result,
                      })}
                    </div>
                  `
            }
            ${
              groupConfig != null
                ? html`
                    <div class="col-lg-12">
                      ${GroupWorkInfoContainer({
                        groupConfig,
                        groupInfo,
                        userCanAssignRoles,
                        csrfToken: resLocals.__csrf_token,
                      })}
                    </div>
                  `
                : ''
            }
          </div>

          ${
            resLocals.assessment_instance.open && resLocals.assessment_instance_remaining_ms
              ? html`
                  <div class="alert alert-secondary mt-4" role="alert">
                    <div class="row">
                      <div class="col-md-2 col-sm-12 col-xs-12">
                        <div id="countdownProgress"></div>
                      </div>
                      <div class="col-md-10 col-sm-12 col-xs-12">
                        زمان باقی‌مانده: <span id="countdownDisplay" dir="ltr"></span>
                      </div>
                    </div>
                  </div>
                `
              : ''
          }
          ${
            showDeadlineRadar &&
            resLocals.assessment.type === 'Homework' &&
            resLocals.assessment_instance.open
              ? StudentDeadlineRadar({
                  authzResult: resLocals.authz_result,
                  displayTimezone: resLocals.course_instance.display_timezone,
                })
              : ''
          }
          ${
            resLocals.assessment_text_templated
              ? html`
                  <div class="card bg-light mb-0 mt-4">
                    <div class="card-body">${unsafeHtml(resLocals.assessment_text_templated)}</div>
                  </div>
                `
              : ''
          }
          ${
            nextUnlock && resLocals.assessment.type === 'Homework' && !resLocals.lockdown_browser
              ? html`
                  <div class="sh-next-unlock-strip mt-3">
                    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
                      <div class="d-flex align-items-center gap-2 small">
                        <span class="sh-next-unlock-icon">
                          <i class="${nextUnlock.iconClass}" aria-hidden="true"></i>
                        </span>
                        <span>
                          <strong class="text-body">نزدیک‌ترین مدال بعدی:</strong>
                          ${nextUnlock.messageFa}
                          <bdi dir="ltr" class="badge sh-chip-primary sh-tabular sh-en-term ms-1"
                            >+${toPersianDigits(nextUnlock.xpReward)} XP</bdi
                          >
                        </span>
                      </div>
                      <div class="d-flex align-items-center gap-2">
                        <div class="progress" style="width: 96px; height: 7px;">
                          <div
                            class="progress-bar sh-progress-brand"
                            style="width: ${nextUnlock.progressPerc}%"
                          ></div>
                        </div>
                        <span class="small text-body-secondary sh-tabular">
                          ${toPersianDigits(nextUnlock.currentValue)} از
                          ${toPersianDigits(nextUnlock.nextTarget)}
                        </span>
                        <a
                          href="${resLocals.urlPrefix}/gradebook#tab-achievements"
                          class="small fw-semibold text-decoration-none"
                        >
                          همه مدال‌ها ←
                        </a>
                      </div>
                    </div>
                  </div>
                `
              : ''
          }
        </div>

        <div class="table-responsive">
          <table
            class="table table-sm table-hover sh-question-table mb-0"
            aria-label="Questions"
            data-testid="assessment-questions"
          >
            <thead>
              ${InstanceQuestionTableHeader({
                resLocals,
                someQuestionsAllowRealTimeGrading,
              })}
            </thead>
            ${QuestionTableBody({
              rows: instance_question_rows,
              courseInstanceId: resLocals.course_instance.id,
              displayTimezone: resLocals.course_instance.display_timezone,
              assessmentType: resLocals.assessment.type,
              showQuestionTitles: !!resLocals.assessment.show_question_titles,
              someQuestionsAllowRealTimeGrading,
              someQuestionsForbidRealTimeGrading,
              hasAutoGradingQuestion: resLocals.has_auto_grading_question,
              hasManualGradingQuestion: resLocals.has_manual_grading_question,
              assessmentInstanceOpen: !!resLocals.assessment_instance.open,
              isGroupAssessment: !!groupConfig,
              zoneTitleColspan,
              userGroupRoles,
              isLockpointCrossable,
              hasUnmetAdvanceScorePercBeforeLockpoint,
              questionStatsMap,
              oneshotAqIds: oneshotAqSet,
              firstBloodAqIds: firstBloodAqSet,
              firstBloodByAqId,
              crownsByAqId,
              currentUserId: resLocals.user.id,
              showFirstBloodHunt,
            })}
          </table>
        </div>

        ${
          showCardFooter
            ? html`
                <div class="card-footer d-flex flex-column gap-3">
                  ${
                    showExamFooterContent
                      ? ExamFooterContent({
                          someQuestionsAllowRealTimeGrading,
                          someQuestionsForbidRealTimeGrading,
                          savedAnswers,
                          suspendedSavedAnswers,
                          authorizedEdit: resLocals.authz_result.authorized_edit,
                          hasPassword: resLocals.authz_result.password != null,
                          showClosedAssessment: resLocals.authz_result.show_closed_assessment,
                          csrfToken: resLocals.__csrf_token,
                        })
                      : ''
                  }
                  ${
                    showUnauthorizedEditWarning
                      ? html`
                          <div class="alert alert-warning mb-0" role="alert">
                            You are viewing the assessment of a different user and so are not
                            authorized to submit questions for grading or to mark the assessment as
                            complete.
                          </div>
                        `
                      : ''
                  }
                </div>
              `
            : ''
        }
      </div>

      ${
        resLocals.assessment.allow_personal_notes
          ? PersonalNotesPanel({
              fileList: resLocals.file_list,
              context: 'assessment',
              courseInstanceId: resLocals.course_instance.id,
              assessment_instance: resLocals.assessment_instance,
              csrfToken: resLocals.__csrf_token,
              authz_result: resLocals.authz_result,
              lockdownBrowser: resLocals.lockdown_browser,
            })
          : ''
      }
      ${InstructorInfoPanel({
        course: resLocals.course,
        course_instance: resLocals.course_instance,
        assessment: resLocals.assessment,
        assessment_instance: resLocals.assessment_instance,
        instance_group: resLocals.instance_group,
        instance_group_uid_list: resLocals.instance_group_uid_list,
        instance_user: resLocals.instance_user,
        authz_data: resLocals.authz_data,
        questionContext: resLocals.assessment.type === 'Exam' ? 'student_exam' : 'student_homework',
        csrfToken: resLocals.__csrf_token,
      })}
    `,
  });
}

function AssessmentStatus({
  assessment,
  assessment_instance,
  displayTimezone,
  authz_result,
}: {
  assessment: Assessment;
  assessment_instance: AssessmentInstance;
  displayTimezone: string;
  authz_result: AssessmentInstanceAuthzResult;
}) {
  if (assessment_instance.open && authz_result.active) {
    return html`
      تکلیف هم‌اکنون <strong>فعال (باز)</strong> است و می‌توانید به سوالات پاسخ دهید.
      <br />
      مهلت و اعتبار: ${formatStudentCreditDisplay(authz_result, displayTimezone)}
      ${
        assessment.modern_access_control
          ? StudentAccessTimelineSchedule({
              accessTimeline: authz_result.access_timeline,
              displayTimezone,
            })
          : StudentAccessRulesSchedule({
              accessRules: authz_result.access_rules,
              displayTimezone,
            })
      }
    `;
  }

  return html`مهلت این ارزیابی <strong>به پایان رسیده (بسته شده)</strong> و امکان ارسال پاسخ جدید
    وجود ندارد.`;
}

function RealTimeGradingInformationAlert({
  instance_question_rows,
  assessment_instance,
}: {
  instance_question_rows: InstanceQuestionRow[];
  assessment_instance: AssessmentInstance;
}) {
  const allQuestionsDisabled = instance_question_rows.every(
    (row) => !row.assessment_question.allow_real_time_grading,
  );
  const someQuestionsDisabled = instance_question_rows.some(
    (row) => !row.assessment_question.allow_real_time_grading,
  );

  if (allQuestionsDisabled && assessment_instance.open) {
    return html`
      <div class="alert alert-warning">
        این ارزیابی پس از پایان مهلت و ثبت نهایی تصحیح خواهد شد. پاسخ‌های خود را در هر سوال ذخیره
        نمایید.
      </div>
    `;
  } else if (someQuestionsDisabled && assessment_instance.open) {
    return html`
      <div class="alert alert-info">
        برخی از سوالات به صورت خودکار و بلادرنگ تصحیح می‌شوند و برخی دیگر پس از پایان مهلت تصحیح خواهند
        شد.
      </div>
    `;
  }
}

function InstanceQuestionTableHeader({
  resLocals,
  someQuestionsAllowRealTimeGrading,
}: {
  resLocals: ResLocalsForPage<'assessment-instance'> & {
    has_manual_grading_question: boolean;
    has_auto_grading_question: boolean;
    assessment_text_templated: string | null;
  };
  someQuestionsAllowRealTimeGrading: boolean;
}) {
  const trailingColumns =
    resLocals.assessment.type === 'Exam'
      ? html`
          ${
            resLocals.has_auto_grading_question && someQuestionsAllowRealTimeGrading
              ? html`
                  <th class="text-center">نمره در دسترس ${ExamQuestionHelpAvailablePoints()}</th>
                  <th class="text-center">نمره کسب‌شده ${ExamQuestionHelpAwardedPoints()}</th>
                `
              : resLocals.has_auto_grading_question && resLocals.has_manual_grading_question
                ? html`
                    <th class="text-center">نمره خودکار</th>
                    <th class="text-center">نمره دستی</th>
                    <th class="text-center">مجموع نمرات</th>
                  `
                : html`<th class="text-center">نمره</th>`
          }
        `
      : html`
          ${
            resLocals.has_auto_grading_question
              ? html`
                  <th class="text-center">ارزش سوال</th>
                  <th class="text-center">تاریخچه تلاش‌ها</th>
                `
              : ''
          }
          <th class="text-center">نمره کسب‌شده</th>
        `;

  return html`
    ${
      resLocals.assessment.type === 'Exam'
        ? html`
            ${
              resLocals.has_auto_grading_question &&
              resLocals.has_manual_grading_question &&
              someQuestionsAllowRealTimeGrading
                ? html`
                    <tr>
                      <th rowspan="2">سوال</th>
                      <th rowspan="2">وضعیت</th>
                      <th class="text-center" colspan="2" scope="colgroup">تصحیح خودکار</th>
                      <th class="text-center" rowspan="2">نمره دستی</th>
                      <th class="text-center" rowspan="2">مجموع نمرات</th>
                    </tr>
                    <tr>
                      ${trailingColumns}
                    </tr>
                  `
                : html`
                    <tr>
                      <th>سوال</th>
                      <th>وضعیت</th>
                      ${trailingColumns}
                    </tr>
                  `
            }
          `
        : html`
            ${
              resLocals.has_auto_grading_question && resLocals.has_manual_grading_question
                ? html`
                    <tr>
                      <th rowspan="2">سوال</th>
                      <th class="text-center" colspan="3" scope="colgroup">تصحیح خودکار</th>
                      <th class="text-center" rowspan="2">نمره دستی</th>
                      <th class="text-center" rowspan="2">مجموع نمرات</th>
                    </tr>
                    <tr>
                      ${trailingColumns}
                    </tr>
                  `
                : html`
                    <tr>
                      <th>سوال</th>
                      ${trailingColumns}
                    </tr>
                  `
            }
          `
    }
  `;
}

function ExamQuestionHelpAvailablePoints() {
  return html`
    <button
      type="button"
      class="btn btn-xs btn-ghost"
      data-bs-toggle="popover"
      data-bs-container="body"
      data-bs-html="true"
      data-bs-placement="auto"
      data-bs-title="نمره در دسترس"
      data-bs-content="تعداد نمره‌ای که برای پاسخ ۱۰۰٪ صحیح در تلاش بعدی دریافت خواهید کرد. در صورتی که امکان تلاش مجدد وجود داشته باشد، فهرستی از نمرات نشان داده می‌شود که مقدار n-ام نشان‌دهنده نمره حاصل از پاسخ صحیح در تلاش n-ام است."
    >
      <i class="fa fa-question-circle" aria-hidden="true"></i>
    </button>
  `;
}

function ExamQuestionHelpAwardedPoints() {
  return html`
    <button
      type="button"
      class="btn btn-xs btn-ghost"
      data-bs-toggle="popover"
      data-bs-container="body"
      data-bs-html="true"
      data-bs-placement="auto"
      data-bs-title="نمره کسب‌شده"
      data-bs-content="تعداد نمره‌ای که تاکنون کسب کرده‌اید، به صورت کسری از کل نمره ممکن این سوال."
    >
      <i class="fa fa-question-circle" aria-hidden="true"></i>
    </button>
  `;
}

function ConfirmFinishModal({
  instance_question_rows,
  csrfToken,
}: {
  instance_question_rows: InstanceQuestionRow[];
  csrfToken: string;
}) {
  const all_questions_answered = instance_question_rows.every(
    (row) => row.instance_question.status !== 'unanswered',
  );

  return Modal({
    id: 'confirmFinishModal',
    title: 'اتمام و ثبت نهایی آزمون',
    body: html`
      ${
        !all_questions_answered
          ? html`<div class="alert alert-warning">
              هنوز سوالاتی وجود دارند که پاسخ داده نشده‌اند.
            </div>`
          : ''
      }
      <p class="text-danger">
        <strong>هشدار</strong>: پس از اتمام آزمون، امکان پاسخگویی مجدد یا ویرایش پاسخ‌ها را نخواهید
        داشت.
      </p>
      <p>آیا از پایان قطعی آزمون و بستن آن اطمینان دارید؟</p>
    `,
    footer: html`
      <input type="hidden" name="__csrf_token" value="${csrfToken}" />
      <button type="button" data-bs-dismiss="modal" class="btn btn-secondary">انصراف</button>
      <button type="submit" class="btn btn-danger" name="__action" value="finish">
        ثبت و پایان قطعی آزمون
      </button>
    `,
  });
}
