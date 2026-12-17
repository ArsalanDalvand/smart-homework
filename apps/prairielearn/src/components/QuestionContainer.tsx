import { EncodedData } from '@prairielearn/browser-utils';
import { type HtmlValue, escapeHtml, html, joinHtml, unsafeHtml } from '@prairielearn/html';
import { run } from '@prairielearn/run';

import type {
  CounterClockwiseRotationDegrees,
  InstanceQuestionAIGradingInfo,
} from '../ee/lib/ai-grading/types.js';
import { formatStudentQuestionTitle } from '../lib/assessment.shared.js';
import { ansiToHtml } from '../lib/chalk.js';
import { config } from '../lib/config.js';
import { type CopyTarget } from '../lib/copy-content.js';
import type {
  AssessmentQuestion,
  Course,
  CourseInstance,
  GroupConfig,
  InstanceQuestion,
  Question,
  User,
  Variant,
} from '../lib/db-types.js';
import { type GroupInfo, getRoleNamesForUser } from '../lib/groups.shared.js';
import { idsEqual } from '../lib/id.js';
import {
  encodeUserWatermark,
  encodeUserWatermarkBase64,
  injectWatermarkIntoHtml,
} from '../lib/integrity/watermark.js';
import { issueMailtoLink } from '../lib/issues.shared.js';
import { formatGregorianTooltip, formatJalaliFriendly, toPersianDigits } from '../lib/jalali.js';
import type { IssueRenderData } from '../lib/question-render.types.js';
import type { UntypedResLocals } from '../lib/res-locals.types.js';
import type { SimpleVariantWithScore } from '../models/variant.js';

import { AiGradingHtmlPreview } from './AiGradingHtmlPreview.js';
import { Modal } from './Modal.js';
import type { QuestionContext, QuestionRenderContext } from './QuestionContainer.types.js';
import { type SubmissionForRender, SubmissionPanel } from './SubmissionPanel.js';

// Only shows this many recent submissions by default
const MAX_TOP_RECENTS = 3;

export function QuestionContainer({
  resLocals,
  questionContext,
  questionRenderContext,
  showFooter = true,
  manualGradingPreviewUrl,
  aiGradingPreviewUrl,
  renderSubmissionSearchParams,
  questionCopyTargets = null,
  aiGradingInfo,
}: {
  resLocals: UntypedResLocals;
  questionContext: QuestionContext;
  questionRenderContext?: QuestionRenderContext;
  showFooter?: boolean;
  manualGradingPreviewUrl?: string;
  aiGradingPreviewUrl?: string;
  renderSubmissionSearchParams?: URLSearchParams;
  questionCopyTargets?: CopyTarget[] | null;
  aiGradingInfo?: InstanceQuestionAIGradingInfo;
}) {
  const {
    question,
    issues,
    variant,
    variantToken,
    questionJsonBase64,
    course,
    course_instance,
    authz_data,
    is_administrator,
    submissions,
    submissionHtmls,
    answerHtml,
  } = resLocals;

  const isAiGradingPreview = questionRenderContext === 'ai_grading';
  // The AI grader always receives the answer when it is non-blank, regardless of `showCorrectAnswer`.
  const answerVisible = isAiGradingPreview ? !!answerHtml.trim() : resLocals.showCorrectAnswer;
  const answerBody = isAiGradingPreview
    ? AiGradingHtmlPreview(answerHtml.trim())
    : unsafeHtml(answerHtml);

  return html`
    <div
      class="question-container mb-4"
      data-grading-method="${question.grading_method}"
      data-variant-id="${variant.id}"
      data-variant-token="${variantToken}"
      data-workspace-id="${variant.workspace_id}"
    >
      ${
        question.type !== 'Freeform'
          ? html`<div hidden class="question-data">${questionJsonBase64}</div>`
          : ''
      }
      ${issues.map((issue: IssueRenderData) =>
        IssuePanel({ issue, course, course_instance, authz_data, is_administrator }),
      )}
      ${
        question.type === 'Freeform'
          ? html`
              <form class="question-form" name="question-form" method="POST" autocomplete="off">
                ${QuestionPanel({
                  resLocals,
                  questionContext,
                  questionRenderContext,
                  showFooter,
                  manualGradingPreviewUrl,
                  aiGradingPreviewUrl,
                  questionCopyTargets,
                })}
              </form>
            `
          : QuestionPanel({ resLocals, showFooter, questionContext })
      }
      ${
        // The AI grader omits a blank answer, so the preview omits the card entirely.
        !isAiGradingPreview || answerVisible
          ? html`
              <div class="card mb-3 grading-block${answerVisible ? '' : ' d-none'}">
                <div class="card-header bg-secondary text-white">
                  <h2>پاسخ صحیح / نمونه</h2>
                </div>
                <div class="card-body overflow-x-auto answer-body">
                  ${answerVisible ? answerBody : ''}
                </div>
              </div>
            `
          : ''
      }
      ${
        ['instructor', 'manual_grading'].includes(questionContext)
          ? html`
              <div class="js-ai-grading-explanation-slot">
                ${
                  aiGradingInfo
                    ? AIGradingExplanation({
                        model: aiGradingInfo.model,
                        explanation: aiGradingInfo.explanation,
                        hasImage: aiGradingInfo.hasImage,
                        rotationCorrectionDegrees: aiGradingInfo.rotationCorrectionDegrees,
                      })
                    : ''
                }
              </div>
              <div class="js-ai-grading-prompt-slot">
                ${aiGradingInfo?.prompt ? AIGradingPrompt({ prompt: aiGradingInfo.prompt }) : ''}
              </div>
            `
          : ''
      }
      ${
        submissions.length > 0
          ? html`
              ${SubmissionList({
                resLocals,
                questionContext,
                questionRenderContext,
                submissions: submissions.slice(0, MAX_TOP_RECENTS),
                submissionHtmls,
                submissionCount: submissions.length,
                renderSubmissionSearchParams,
              })}
              ${
                submissions.length > MAX_TOP_RECENTS
                  ? html`
                      <div class="mb-3 d-flex justify-content-center">
                        <button
                          class="btn btn-outline-secondary btn-sm show-hide-btn collapsed"
                          type="button"
                          data-bs-toggle="collapse"
                          data-bs-target="#more-submissions-collapser"
                          aria-expanded="false"
                          aria-controls="more-submissions-collapser"
                        >
                          نمایش / پنهان‌سازی پاسخ‌های قبلی
                          <i class="fa fa-angle-up ms-1 expand-icon"></i>
                        </button>
                      </div>

                      <div id="more-submissions-collapser" class="collapse">
                        ${SubmissionList({
                          resLocals,
                          questionContext,
                          questionRenderContext,
                          submissions: submissions.slice(MAX_TOP_RECENTS),
                          submissionHtmls: submissionHtmls.slice(MAX_TOP_RECENTS),
                          submissionCount: submissions.length,
                          renderSubmissionSearchParams,
                        })}
                      </div>
                    `
                  : ''
              }
            `
          : ''
      }
      ${CopyQuestionModal({ resLocals, questionCopyTargets })}
    </div>
  `;
}

export function AIGradingPrompt({ prompt }: { prompt: string }) {
  return html`
    <div class="card mb-3 grading-block">
      <div
        class="card-header collapsible-card-header bg-secondary text-white d-flex align-items-center"
      >
        <h2>پرامپت داوری هوش مصنوعی</h2>
        <button
          type="button"
          class="expand-icon-container btn btn-outline-light btn-sm text-nowrap ms-auto collapsed"
          data-bs-toggle="collapse"
          data-bs-target="#ai-grading-prompt-body"
          aria-expanded="false"
          aria-controls="ai-grading-prompt-body"
        >
          <i class="fa fa-angle-up ms-1 expand-icon"></i>
        </button>
      </div>
      <div
        class="card-body collapse js-submission-body js-collapsible-card-body"
        id="ai-grading-prompt-body"
      >
        <h5 class="card-title">متن خام پرامپت</h5>
        <pre class="mb-0"><code>${prompt}</code></pre>
      </div>
    </div>
  `;
}

export function AIGradingExplanation({
  model,
  explanation,
  hasImage,
  rotationCorrectionDegrees,
}: {
  model: InstanceQuestionAIGradingInfo['model'];
  explanation: string | null;
  hasImage: boolean;
  rotationCorrectionDegrees: Record<string, CounterClockwiseRotationDegrees> | null;
}) {
  const rotationCorrectionApplied =
    rotationCorrectionDegrees && Object.keys(rotationCorrectionDegrees).length > 0;

  return html`
    <div
      id="ai-grading-explanation"
      class="card mb-3 grading-block"
      style="scroll-margin-top: 10px;"
    >
      <div
        class="card-header collapsible-card-header bg-secondary text-white d-flex align-items-center"
      >
        <h2>استدلال و توضیحات داوری هوش مصنوعی</h2>
        <button
          type="button"
          class="expand-icon-container btn btn-outline-light btn-sm text-nowrap ms-auto flex-shrink-0"
          data-bs-toggle="collapse"
          data-bs-target="#ai-grading-explanation-body"
          aria-expanded="true"
          aria-controls="ai-grading-explanation-body"
        >
          <i class="fa fa-angle-up ms-1 expand-icon"></i>
        </button>
      </div>
      <div
        class="js-submission-body js-collapsible-card-body show"
        id="ai-grading-explanation-body"
      >
        <div class="card-body">
          ${
            hasImage && rotationCorrectionApplied
              ? html`<div class="alert alert-warning mb-3" role="alert">
                  <p>
                    یک یا چند تصویر ارسالی دانشجو چرخش غیرصحیح داشتند. سامانه زاویه آن‌ها را پیش از
                    داوری هوش مصنوعی به صورت خودکار اصلاح نمود.
                  </p>
                  <div class="card table-responsive mb-0" style="max-width: 800px;">
                    <table class="table table-sm mb-0">
                      <thead class="table-light">
                        <tr>
                          <th class="text-nowrap">نام تصویر</th>
                          <th class="text-nowrap">اصلاح زاویه</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${Object.entries(rotationCorrectionDegrees).map(
                          ([filename, degrees]) => html`
                            <tr>
                              <td class="text-nowrap"><code>${filename}</code></td>
                              <td>${degrees}&deg;</td>
                            </tr>
                          `,
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>`
              : ''
          }
          ${
            explanation
              ? html`
                  <pre class="mb-0 overflow-visible mathjax_process" style="white-space: pre-wrap;">
${explanation}
</pre>
                `
              : ''
          }
        </div>
        <div class="card-footer small text-body-secondary">
          ${
            model
              ? html`داوری‌شده توسط مدل هوشمند
                  <span class="font-monospace text-break">${model}</span>`
              : 'مدل ثبت نشده است'
          }
        </div>
      </div>
    </div>
  `;
}

function IssuePanel({
  issue,
  course,
  course_instance,
  authz_data,
  is_administrator,
}: {
  issue: IssueRenderData;
  course: Course;
  course_instance?: CourseInstance;
  authz_data: Record<string, any>;
  is_administrator: boolean;
}) {
  // There are three situations in which the issue need not be anonymized:
  //
  //  1) The issue is not associated with a course instance. The only way
  //     for a user to generate an issue that is not associated with a course
  //     instance is if they are an instructor, so there are no student data
  //     to be protected in this case.
  //
  //  2) We are accessing this page through a course instance, the issue is
  //     associated with the same course instance, and the user has student
  //     data view access.
  //
  // Otherwise, all issues must be anonymized.
  const showUserName =
    !issue.course_instance_id ||
    (course_instance &&
      idsEqual(course_instance.id, issue.course_instance_id) &&
      authz_data.has_course_instance_permission_view);

  const mailtoLink = issueMailtoLink(issue);
  const userUid = issue.user_uid || '-';
  const userUidLink = mailtoLink ? html`<a href="${mailtoLink}">${userUid}</a>` : userUid;

  return html`
    <div class="card mb-3">
      <div
        class="card-header ${issue.open === true ? 'bg-danger' : 'bg-secondary'} text-white d-flex flex-wrap align-items-center justify-content-between gap-2"
      >
        ${issue.manually_reported ? 'اشکال گزارش‌شده دستی' : 'گزارش اشکال'}
        <span class="badge text-bg-light"
          >${issue.open === null ? 'نامشخص' : issue.open ? 'بررسی‌نشده' : 'رسیدگی‌شده'}</span
        >
      </div>

      <div class="table-responsive">
        <table
          class="table table-sm table-hover two-column-description"
          aria-label="اطلاعات گزارش اشکال"
        >
          <tbody>
            ${
              showUserName
                ? html`
                    ${
                      issue.user_id != null
                        ? html`
                            <tr>
                              <th>کاربر:</th>
                              <td>${issue.user_name || '-'} (${userUidLink})</td>
                            </tr>
                          `
                        : ''
                    }
                    <tr>
                      <th>شرح دانشجو:</th>
                      <td style="white-space: pre-wrap;">${issue.student_message}</td>
                    </tr>
                    <tr>
                      <th>پاسخ کادر آموزشی:</th>
                      <td>${issue.instructor_message}</td>
                    </tr>
                  `
                : authz_data.has_course_permission_preview
                  ? html`
                      <tr>
                        <th>شرح دانشجو:</th>
                        <td style="white-space: pre-wrap;">${issue.student_message}</td>
                      </tr>
                      <tr>
                        <th>پاسخ کادر آموزشی:</th>
                        <td>${issue.instructor_message}</td>
                      </tr>
                    `
                  : html`
                      <tr>
                        <th>شرح پیام:</th>
                        <td style="white-space: pre-wrap;">${issue.student_message}</td>
                      </tr>
                    `
            }
            <tr>
              <th>شناسه:</th>
              <td>${issue.id}</td>
            </tr>
            <tr>
              <th>تاریخ:</th>
              <td>
                ${html`<span title="${formatGregorianTooltip(issue.date!, course_instance?.display_timezone ?? course.display_timezone)}">${formatJalaliFriendly(issue.date!, course_instance?.display_timezone ?? course.display_timezone)}</span>`}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      ${
        config.devMode || authz_data.has_course_permission_view
          ? html`
              <ul
                class="list-group list-group-flush border-top"
                style="--bs-list-group-item-padding-x: 1.25rem; --bs-list-group-item-padding-y: 0.25rem;"
              >
                ${
                  issue.system_data?.courseErrData
                    ? html`
                        <li class="list-group-item">
                          <p class="mb-2"><strong>گزارش کنسول:</strong></p>
                          <pre
                            class="bg-dark text-white rounded p-3 mb-0"
                            style="max-height: 60vh;"
                          >
${unsafeHtml(ansiToHtml(issue.system_data.courseErrData.outputBoth))}</pre>
                        </li>
                      `
                    : ''
                }
                ${IssueDataCollapse({
                  label: 'داده‌های وابسته',
                  collapseId: `issue-course-data-${issue.id}`,
                  data: issue.course_data,
                })}
                ${
                  is_administrator
                    ? IssueDataCollapse({
                        label: 'داده‌های سیستمی',
                        collapseId: `issue-system-data-${issue.id}`,
                        data: issue.system_data,
                      })
                    : ''
                }
              </ul>
            `
          : ''
      }
    </div>
  `;
}

function IssueDataCollapse({
  label,
  collapseId,
  data,
}: {
  label: string;
  collapseId: string;
  data: unknown;
}) {
  return html`
    <li class="list-group-item">
      <p class="mb-0">
        <strong>${label}:</strong>
        <button
          type="button"
          class="btn btn-xs btn-secondary"
          data-bs-toggle="collapse"
          href="#${collapseId}"
          aria-expanded="false"
          aria-controls="${collapseId}"
        >
          نمایش / بستن
        </button>
      </p>
      <div class="collapse" id="${collapseId}">
        <pre class="bg-dark text-white rounded p-3 mt-2 mb-0" style="max-height: 60vh;">
${JSON.stringify(data, null, '    ')}</pre>
      </div>
    </li>
  `;
}

const EN_PAREN_REGEX = /\([A-Za-z][^()]*[A-Za-z0-9]\)/g;

function formatBidiTitleText(text: string): HtmlValue {
  const parts: HtmlValue[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(EN_PAREN_REGEX)) {
    const start = match.index;
    if (start > lastIndex) {
      parts.push(html`${text.slice(lastIndex, start)}`);
    }
    parts.push(html`<bdi dir="ltr">${match[0]}</bdi>`);
    lastIndex = start + match[0].length;
  }
  if (lastIndex === 0) return text;
  if (lastIndex < text.length) {
    parts.push(html`${text.slice(lastIndex)}`);
  }
  return joinHtml(parts);
}

export function QuestionTitle({
  questionContext,
  question,
  questionNumber,
  showQuestionTitles,
}: {
  questionContext: QuestionContext;
  question: Question;
  questionNumber: string;
  showQuestionTitles?: boolean;
}): HtmlValue {
  const hasTitle = !!question.title?.trim();

  if (questionContext === 'student_homework') {
    return formatBidiTitleText(
      formatStudentQuestionTitle({
        assessmentType: 'Homework',
        questionNumber,
        questionTitle: question.title,
        showQuestionTitles,
      }),
    );
  }

  if (questionContext === 'student_exam') {
    return formatBidiTitleText(
      formatStudentQuestionTitle({
        assessmentType: 'Exam',
        questionNumber,
        questionTitle: question.title,
        showQuestionTitles,
      }),
    );
  }

  return hasTitle
    ? formatBidiTitleText(question.title ?? '')
    : html`<span class="font-monospace">${question.qid}</span>`;
}

interface QuestionFooterResLocals {
  showSaveButton: boolean;
  showGradeButton: boolean;
  disableSaveButton: boolean;
  disableGradeButton: boolean;
  showNewVariantButton: boolean;
  showTryAgainButton: boolean;
  hasAttemptsOtherVariants: boolean;
  variantAttemptsLeft: number;
  variantAttemptsTotal: number;
  newVariantUrl: string;
  tryAgainUrl: string;
  question: Question;
  variant: Variant;
  instance_question: InstanceQuestion | null;
  assessment_question: AssessmentQuestion | null;
  instance_question_info: Record<string, any>;
  authz_result: Record<string, any> | null;
  allowGradeLeftMs: number;
  group_config: GroupConfig | null;
  group_info: GroupInfo | null;
  group_role_permissions: {
    can_view: boolean;
    can_submit: boolean;
  } | null;
  user: User;
  __csrf_token: string;
}

function QuestionFooter({
  resLocals,
  questionContext,
}: {
  resLocals: QuestionFooterResLocals;
  questionContext: QuestionContext;
}) {
  if (resLocals.question.type === 'Freeform') {
    return html`
      <div class="card-footer" id="question-panel-footer">
        <input
          type="hidden"
          name="__csrf_token"
          value="${resLocals.__csrf_token}"
          data-skip-unload-check="true"
        />
        ${QuestionFooterContent({ resLocals, questionContext })}
      </div>
    `;
  } else {
    return html`
      <div class="card-footer" id="question-panel-footer">
        <form class="question-form" name="question-form" method="POST">
          <input
            type="hidden"
            name="__csrf_token"
            value="${resLocals.__csrf_token}"
            data-skip-unload-check="true"
          />
          ${QuestionFooterContent({ resLocals, questionContext })}
        </form>
      </div>
    `;
  }
}

export function QuestionFooterContent({
  resLocals,
  questionContext,
}: {
  resLocals: Omit<QuestionFooterResLocals, '__csrf_token'>;
  questionContext: QuestionContext;
}) {
  const {
    showSaveButton,
    showGradeButton,
    disableSaveButton,
    disableGradeButton,
    showNewVariantButton,
    showTryAgainButton,
    hasAttemptsOtherVariants,
    variantAttemptsLeft,
    variantAttemptsTotal,
    newVariantUrl,
    tryAgainUrl,
    question,
    variant,
    instance_question,
    assessment_question,
    instance_question_info,
    authz_result,
    allowGradeLeftMs,
    group_config,
    group_info,
    group_role_permissions,
    user,
  } = resLocals;

  const contents = run(() => {
    if (questionContext === 'student_exam' && variantAttemptsLeft === 0) {
      return 'این سوال تکمیل شده و امکان پاسخگویی مجدد ندارد.';
    }

    if (authz_result?.authorized_edit === false) {
      return html`<div class="alert alert-warning mb-0" role="alert">
        شما در حال مشاهده سوال کاربری دیگر هستید و مجاز به ذخیره پاسخ، ارسال برای تصحیح یا امتحان
        گونه جدید نیستید.
      </div>`;
    }

    return html`
      <div class="row">
        <div class="col d-flex justify-content-between flex-wrap gap-2">
          <span class="d-flex align-items-center gap-2 flex-wrap">
            ${
              showSaveButton
                ? html`
                    <button
                      type="submit"
                      class="btn btn-info question-save disable-on-submit order-2"
                      ${disableSaveButton ? 'disabled' : ''}
                      ${question.type === 'Freeform' ? html`name="__action" value="save"` : ''}
                    >
                      ${showGradeButton ? 'ذخیره پیش‌نویس' : 'ذخیره پاسخ'}
                    </button>
                  `
                : ''
            }
            ${
              showGradeButton
                ? html`
                    <button
                      type="submit"
                      class="btn btn-primary question-grade disable-on-submit order-1"
                      ${disableGradeButton ? 'disabled' : ''}
                      ${question.type === 'Freeform' ? html`name="__action" value="grade"` : ''}
                    >
                      ارسال و تصحیح خودکار
                      ${
                        variantAttemptsTotal > 0
                          ? variantAttemptsLeft > 1
                            ? html`
                                <small class="fst-italic ms-2 sh-tabular">
                                  (${toPersianDigits(variantAttemptsLeft)} تلاش باقی‌مانده)
                                </small>
                              `
                            : variantAttemptsLeft === 1 && variantAttemptsTotal > 1
                              ? html`<small class="fst-italic ms-2">(آخرین تلاش)</small>`
                              : variantAttemptsLeft === 1
                                ? html`<small class="fst-italic ms-2">(تک تلاش)</small>`
                                : ''
                          : questionContext === 'student_homework'
                            ? html`<small class="fst-italic ms-2">(تلاش نامحدود)</small>`
                            : ''
                      }
                    </button>
                  `
                : ''
            }
            ${
              group_config?.has_roles && !group_role_permissions?.can_submit && group_info
                ? html`
                    <button
                      type="button"
                      class="btn btn-xs btn-ghost me-1"
                      data-bs-toggle="popover"
                      data-bs-content="نقش گروهی شما (${getRoleNamesForUser(group_info, user).join(
                        ', ',
                      )}) مجاز به ارسال پاسخ برای این سوال نیست."
                      aria-label="ارسال پاسخ مسدود شده است"
                    >
                      <i class="fa fa-lock" aria-hidden="true"></i>
                    </button>
                  `
                : ''
            }
          </span>
          <div class="d-flex">
            ${
              question.type === 'Freeform'
                ? html`
                    <input
                      type="hidden"
                      name="__variant_id"
                      value="${variant.id}"
                      data-skip-unload-check="true"
                    />
                  `
                : html`
                    <input type="hidden" name="postData" class="postData" />
                    <input type="hidden" name="__action" class="__action" />
                  `
            }
            ${
              showNewVariantButton
                ? html`
                    <a
                      href="${newVariantUrl}"
                      class="btn btn-primary disable-on-click ms-1 js-new-variant-button"
                    >
                      گونه جدید سوال
                    </a>
                  `
                : showTryAgainButton
                  ? html`
                      <a href="${tryAgainUrl}" class="btn btn-primary disable-on-click ms-1">
                        ${
                          instance_question_info.previous_variants?.some(
                            (variant: SimpleVariantWithScore) => variant.open,
                          )
                            ? 'مشاهده آخرین تلاش'
                            : 'تلاش با گونه جدید'
                        }
                      </a>
                    `
                  : hasAttemptsOtherVariants
                    ? html`
                        <small class="fst-italic align-self-center">
                          تلاش‌های تکمیلی با گونه‌های جدید سوال در دسترس است
                        </small>
                        <button
                          type="button"
                          class="btn btn-xs btn-ghost align-self-center ms-1"
                          data-bs-toggle="popover"
                          data-bs-container="body"
                          data-bs-html="true"
                          data-bs-title="توضیح درباره گونه‌های جدید سوال"
                          data-bs-content="${escapeHtml(
                            NewVariantInfo({ variantAttemptsLeft, variantAttemptsTotal }),
                          )}"
                          data-bs-placement="auto"
                        >
                          <i class="fa fa-question-circle" aria-hidden="true"></i>
                        </button>
                      `
                    : ''
            }
            <div class="d-flex flex-column">
              ${AvailablePointsNotes({ questionContext, instance_question, assessment_question })}
              ${
                assessment_question == null || assessment_question.allow_real_time_grading
                  ? ''
                  : html`
                      <small class="fst-italic text-end">
                        این سوال پس از اتمام آزمون تصحیح خواهد شد
                      </small>
                    `
              }
            </div>
          </div>
        </div>
      </div>
      ${SubmitRateFooter({
        questionContext,
        showGradeButton,
        assessment_question,
        allowGradeLeftMs,
      })}
    `;
  });

  return html`<div id="question-panel-footer-content">${contents}</div>`;
}

function SubmitRateFooter({
  questionContext,
  showGradeButton,
  assessment_question,
  allowGradeLeftMs,
}: {
  questionContext: QuestionContext;
  showGradeButton: boolean;
  assessment_question: AssessmentQuestion | null;
  allowGradeLeftMs: number;
}) {
  if (!showGradeButton || !assessment_question?.grade_rate_minutes) return '';
  const popoverContent = html`
    <p>
      پس از کلیک روی دکمه <strong>ارسال و تصحیح خودکار</strong>، پیش از آنکه بتوانید دوباره تصحیح را
      انجام دهید باید ${toPersianDigits(assessment_question.grade_rate_minutes)} دقیقه صبر کنید.
    </p>
    <p>
      همچنان می‌توانید پاسخ خود را هر چند بار که مایل هستید ذخیره کنید.
      ${
        questionContext === 'student_exam'
          ? 'اگر آزمون پیش از تصحیح آخرین پاسخ ذخیره‌شده شما به پایان برسد، پاسخ به‌صورت خودکار برای شما تصحیح خواهد شد.'
          : ''
      }
    </p>
  `;
  return html`
    <div class="row mt-2">
      <div class="col d-flex flex-wrap align-items-center justify-content-between gap-2">
        <span class="d-flex align-items-center">
          <small class="fst-italic sh-tabular">
            امکان تصحیح مجدد هر ${toPersianDigits(assessment_question.grade_rate_minutes)} دقیقه
          </small>
          <button
            type="button"
            class="btn btn-xs btn-ghost"
            data-bs-toggle="popover"
            data-bs-container="body"
            data-bs-html="true"
            data-bs-title="توضیح محدودیت زمانی تصحیح مجدد"
            data-bs-content="${escapeHtml(popoverContent)}"
            data-bs-placement="auto"
          >
            <i class="fa fa-question-circle" aria-hidden="true"></i>
          </button>
        </span>
        ${
          allowGradeLeftMs > 0
            ? html`
                <span class="d-flex">
                  <small class="fst-italic submission-suspended-msg">
                    امکان تصحیح مجدد تا <span id="submission-suspended-display"></span>
                    <div id="submission-suspended-progress" class="border border-info"></div>
                  </small>
                  ${EncodedData(
                    {
                      serverTimeLimitMS: assessment_question.grade_rate_minutes * 60 * 1000,
                      serverRemainingMS: allowGradeLeftMs,
                    },
                    'submission-suspended-data',
                  )}
                </span>
              `
            : ''
        }
      </div>
    </div>
  `;
}

function NewVariantInfo({
  variantAttemptsLeft,
  variantAttemptsTotal,
}: {
  variantAttemptsLeft: number;
  variantAttemptsTotal: number;
}) {
  return html`
    <p>
      این سوال امکان تمرین با گونه‌های مختلف را فراهم می‌کند. هر گونه از نظر مفهومی معادل سوال جاری
      است اما پارامترها و اعداد تصادفی متفاوتی دارد. با وجود اینکه
      ${
        variantAttemptsLeft > 1
          ? `شما ${variantAttemptsLeft} تلاش دیگر در این گونه دارید`
          : variantAttemptsTotal > 1
            ? 'این آخرین تلاش شما در این گونه است'
            : 'شما یک تلاش در این گونه دارید'
      }
      ، می‌توانید گونه‌های جدید نامحدودی را نیز امتحان نمایید.
    </p>
  `;
}

function AvailablePointsNotes({
  questionContext,
  instance_question,
  assessment_question,
}: {
  questionContext: QuestionContext;
  instance_question: InstanceQuestion | null;
  assessment_question: AssessmentQuestion | null;
}) {
  if (questionContext !== 'student_exam' || !instance_question?.points_list) return '';

  const roundedPoints = instance_question.points_list.map((p: number) => Math.round(p * 100) / 100);
  const maxManualPoints = assessment_question?.max_manual_points ?? 0;
  const additional = instance_question.points === 0 ? '' : ' اضافه';
  const attemptSuffix = assessment_question?.allow_real_time_grading ? ' برای این تلاش' : '';

  return html`
    <small class="fst-italic text-end">
      ${`${roundedPoints[0]} امتیاز${additional} در دسترس${attemptSuffix}`}
      ${
        maxManualPoints > 0
          ? roundedPoints[0] > maxManualPoints
            ? html`&mdash; ${Math.round((roundedPoints[0] - maxManualPoints) * 100) / 100} تصحیح
              خودکار، ${maxManualPoints} تصحیح دستی`
            : html`&mdash; تصحیح دستی`
          : ''
      }
      ${
        roundedPoints.length === 2
          ? html`<br />(ارزش تلاش بعدی: ${roundedPoints[1]})`
          : roundedPoints.length > 2
            ? html`<br />(ارزش تلاش‌های بعدی: ${roundedPoints.slice(1).join('، ')})`
            : ''
      }
    </small>
  `;
}

function QuestionPanel({
  resLocals,
  questionContext,
  questionRenderContext,
  showFooter,
  manualGradingPreviewUrl,
  aiGradingPreviewUrl,
  questionCopyTargets,
}: {
  resLocals: UntypedResLocals;
  questionContext: QuestionContext;
  questionRenderContext?: QuestionRenderContext;
  showFooter: boolean;
  manualGradingPreviewUrl?: string;
  aiGradingPreviewUrl?: string;
  questionCopyTargets?: CopyTarget[] | null;
}) {
  const { question, questionHtml, course, instance_question_info } = resLocals;

  // Inject invisible Persian-safe watermark strictly for real student views (never instructor preview/impersonation).
  const isRealStudentView =
    (questionContext === 'student_homework' || questionContext === 'student_exam') &&
    questionRenderContext !== 'ai_grading' &&
    !resLocals.authz_data?.authn_has_course_instance_permission_view &&
    resLocals.authn_user?.id != null &&
    resLocals.user?.id != null &&
    idsEqual(resLocals.authn_user.id, resLocals.user.id);

  const studentWatermark = isRealStudentView ? encodeUserWatermark(resLocals.authn_user.id) : '';
  const renderedQuestionHtml = studentWatermark
    ? injectWatermarkIntoHtml(questionHtml, studentWatermark)
    : questionHtml;
  const watermarkDataAttr = isRealStudentView
    ? encodeUserWatermarkBase64(resLocals.authn_user.id)
    : '';
  // Show even when questionCopyTargets is empty.
  // We'll show a CTA to request a course if the user isn't an editor of any course.

  const showCopyQuestionButton =
    question.type === 'Freeform' &&
    questionCopyTargets != null &&
    (course.template_course || (question.share_source_publicly && questionContext === 'public')) &&
    questionContext !== 'manual_grading';

  return html`
    <div class="card mb-3 question-block">
      <div class="card-header bg-primary text-white d-flex align-items-center gap-2">
        <h1>
          ${QuestionTitle({
            questionContext,
            question,
            questionNumber: instance_question_info?.question_number,
            // Student contexts honor the assessment setting; other contexts always render titles.
            showQuestionTitles:
              questionContext === 'student_exam' || questionContext === 'student_homework'
                ? !!resLocals.assessment?.show_question_titles
                : false,
          })}
        </h1>
        <div class="ms-auto d-flex flex-row gap-1">
          <div class="btn-group">
            ${
              showCopyQuestionButton
                ? html`
                    <button
                      class="btn btn-sm btn-outline-light"
                      type="button"
                      aria-label="کپی کردن سوال"
                      data-bs-toggle="modal"
                      data-bs-target="#copyQuestionModal"
                    >
                      <i class="fa fa-clone"></i>
                      <span class="d-none d-sm-inline">کپی کردن سوال</span>
                    </button>
                  `
                : ''
            }
            ${
              manualGradingPreviewUrl || aiGradingPreviewUrl
                ? html`
                    <div class="btn-group">
                      <button
                        class="btn btn-sm btn-outline-light dropdown-toggle"
                        type="button"
                        aria-expanded="false"
                        data-bs-toggle="dropdown"
                      >
                        حالت نمایش&hellip;
                      </button>
                      <ul
                        class="dropdown-menu dropdown-menu-end"
                        dir="rtl"
                        style="font-family: var(--font-persian)"
                      >
                        ${
                          manualGradingPreviewUrl
                            ? html`
                                <li>
                                  <a class="dropdown-item" href="${manualGradingPreviewUrl}">
                                    نمای تصحیح دستی (Manual Grading)
                                  </a>
                                </li>
                              `
                            : ''
                        }
                        ${
                          aiGradingPreviewUrl
                            ? html`
                                <li>
                                  <a class="dropdown-item" href="${aiGradingPreviewUrl}">
                                    نمای داوری هوش مصنوعی (AI Grading)
                                  </a>
                                </li>
                              `
                            : ''
                        }
                      </ul>
                    </div>
                  `
                : ''
            }
          </div>
        </div>
      </div>
      <div
        class="card-body overflow-x-auto question-body"
        data-q-wm="${watermarkDataAttr || undefined}"
      >
        ${
          questionRenderContext === 'ai_grading'
            ? AiGradingHtmlPreview(questionHtml)
            : unsafeHtml(renderedQuestionHtml)
        }
      </div>
      ${
        showFooter
          ? QuestionFooter({
              // TODO: propagate more precise types upwards.
              resLocals: resLocals as any,
              questionContext,
            })
          : ''
      }
    </div>
  `;
}

function SubmissionList({
  resLocals,
  questionContext,
  questionRenderContext,
  submissions,
  submissionHtmls,
  submissionCount,
  renderSubmissionSearchParams,
}: {
  resLocals: UntypedResLocals;
  questionContext: QuestionContext;
  questionRenderContext?: QuestionRenderContext;
  submissions: SubmissionForRender[];
  submissionHtmls: string[];
  submissionCount: number;
  renderSubmissionSearchParams?: URLSearchParams;
}) {
  return submissions.map((submission, idx) =>
    SubmissionPanel({
      questionContext,
      questionRenderContext,
      question: resLocals.question,
      assessment_question: resLocals.assessment_question,
      instance_question: resLocals.instance_question,
      variant_id: resLocals.variant.id,
      course_instance: resLocals.course_instance,
      course: resLocals.course,
      submission,
      submissionHtml: submissionHtmls[idx],
      submissionCount,
      rubric_data: resLocals.rubric_data,
      urlPrefix: resLocals.urlPrefix,
      renderSubmissionSearchParams,
    }),
  );
}

function CopyQuestionModal({
  questionCopyTargets,
  resLocals,
}: {
  questionCopyTargets: CopyTarget[] | null;
  resLocals: UntypedResLocals;
}) {
  const { question, course } = resLocals;
  if (questionCopyTargets == null) return '';
  return Modal({
    id: 'copyQuestionModal',
    title: 'کپی کردن سوال',
    formAction: questionCopyTargets.at(0)?.copy_url ?? '',
    formClass: 'js-copy-question-form',
    body:
      questionCopyTargets.length === 0
        ? html`
            <p>
              شما دسترسی ویرایشگر در هیچ درسی ندارید، بنابراین امکان کپی این سوال وجود ندارد. اگر
              درسی ندارید، می‌توانید <a href="/pl/request_course">درخواست ایجاد درس جدید</a> ثبت
              نمایید، یا با استاد و مالک درسی که قرار است به آن دسترسی داشته باشید تماس بگیرید.
            </p>
          `
        : html`
            <p>
              این سوال می‌تواند به درسی که در آن دسترسی ویرایشگری دارید کپی شود. درس مقصد را انتخاب
              نمایید:
            </p>
            <select class="form-select" name="to_course_id" required aria-label="درس مقصد">
              ${questionCopyTargets.map(
                (course, index) => html`
                  <option
                    value="${course.id}"
                    data-csrf-token="${course.__csrf_token}"
                    data-copy-url="${course.copy_url}"
                    ${index === 0 ? 'selected' : ''}
                  >
                    ${course.short_name}
                  </option>
                `,
              )}
            </select>
          `,
    footer: html`
      <input
        type="hidden"
        name="__csrf_token"
        value="${questionCopyTargets.at(0)?.__csrf_token ?? ''}"
      />
      <input type="hidden" name="question_id" value="${question.id}" />
      <input type="hidden" name="course_id" value="${course.id}" />
      <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">انصراف</button>
      ${
        questionCopyTargets.length > 0
          ? html`
              <button type="submit" name="__action" value="copy_question" class="btn btn-primary">
                کپی کردن سوال
              </button>
            `
          : ''
      }
    `,
  });
}
