import { EncodedData } from '@prairielearn/browser-utils';
import { compiledStylesheetTag } from '@prairielearn/compiled-assets';
import { html, unsafeHtml } from '@prairielearn/html';

import {
  RegenerateInstanceAlert,
  RegenerateInstanceModal,
} from '../../components/AssessmentRegenerate.js';
import { AssessmentScorePanel } from '../../components/AssessmentScorePanel.js';
import { CalculatorDrawerHeadScripts } from '../../components/CalculatorAssets.js';
import {
  CALCULATOR_PRESETS,
  CalculatorDrawer,
  CalculatorDrawerToggle,
} from '../../components/CalculatorDrawer.js';
import { InstructorInfoPanel } from '../../components/InstructorInfoPanel.js';
import { PageLayout } from '../../components/PageLayout.js';
import { PersonalNotesPanel } from '../../components/PersonalNotesPanel.js';
import { QuestionContainer, QuestionTitle } from '../../components/QuestionContainer.js';
import { QuestionNavSideGroup } from '../../components/QuestionNavigation.js';
import { QuestionScorePanel } from '../../components/QuestionScore.js';
import { assetPath, compiledScriptTag, nodeModulesAssetPath } from '../../lib/assets.js';
import { type CopyTarget } from '../../lib/copy-content.js';
import type { AssessmentTool, User } from '../../lib/db-types.js';
import { getRoleNamesForUser } from '../../lib/groups.shared.js';
import type { SyllabusViolationItem } from '../../lib/integrity/syllabus-constructs.js';
import { toPersianDigits } from '../../lib/jalali.js';
import type { ResLocalsInstanceQuestionRender } from '../../lib/question-render.types.js';
import type { ResLocalsForPage } from '../../lib/res-locals.js';
import type { QuestionClassStat } from '../../lib/student-engagement.js';
import type {
  AchievementTier,
  FirstBloodOwner,
  NextUnlockHint,
} from '../../lib/student-gamification.js';
import type { CommunitySpotlightSolution, SubmissionKudosItem } from '../../lib/student-phase3.js';
import {
  type QuestionEfficiencyComparison,
  type QuestionEfficiencyCrowns,
  type UserQuestionCraftStatus,
  formatMemoryKb,
  formatRuntimeMs,
} from '../../lib/submission-efficiency.js';
import { CalculatorSettingsSchema } from '../../schemas/infoAssessment.js';

export interface StepperQuestionItem {
  instanceQuestionId: string;
  questionNumber: string;
  isCurrent: boolean;
  isSolved: boolean;
  isPartial: boolean;
  isLocked: boolean;
}

export interface QuestionDelightConfig {
  courseInstanceId: string;
  instanceQuestionId: string;
  submissionId: string | null;
  scorePerc: number | null;
  isOneShot: boolean;
  estimatedXp: number;
  nextQuestionUrl: string | null;
  level: number | null;
  levelTitle: string | null;
  assessmentId: string;
  assessmentLabel: string;
  assessmentCompleted: boolean;
  beatsClassPerc: number | null;
  unlockedAchievements: {
    id: string;
    title: string;
    description: string;
    tier: AchievementTier;
  }[];
}

export function StudentInstanceQuestion({
  resLocals,
  independentScrolling,
  renderState,
  userCanDeleteAssessmentInstance,
  assignedGrader,
  lastGrader,
  questionCopyTargets,
  enabledTools = [],
  stepperQuestions = [],
  questionStat = null,
  delightConfig = null,
  firstBloodOwner = null,
  isFirstBloodPending = false,
  showFirstBloodBadge = false,
  nextUnlock = null,
  efficiencyComparison = null,
  craftStatus = null,
  efficiencyCrowns = null,
  instanceKudos = [],
  spotlightSolutions = [],
  assessmentDeadlinePassed = false,
  canAwardKudos = false,
  canToggleSpotlight = false,
  showFileEditorIntegrityNotice = false,
  integrityPreset = 'standard_homework',
  syllabusWarnings = [],
}: {
  independentScrolling: boolean;
  resLocals: ResLocalsForPage<'instance-question'>;
  renderState: ResLocalsInstanceQuestionRender | null;
  userCanDeleteAssessmentInstance: boolean;
  assignedGrader?: User | null;
  lastGrader?: User | null;
  questionCopyTargets?: CopyTarget[] | null;
  enabledTools?: AssessmentTool[];
  stepperQuestions?: StepperQuestionItem[];
  questionStat?: QuestionClassStat | null;
  delightConfig?: QuestionDelightConfig | null;
  firstBloodOwner?: FirstBloodOwner | null;
  isFirstBloodPending?: boolean;
  showFirstBloodBadge?: boolean;
  nextUnlock?: NextUnlockHint | null;
  efficiencyComparison?: QuestionEfficiencyComparison | null;
  craftStatus?: UserQuestionCraftStatus | null;
  efficiencyCrowns?: QuestionEfficiencyCrowns | null;
  instanceKudos?: SubmissionKudosItem[];
  spotlightSolutions?: CommunitySpotlightSolution[];
  assessmentDeadlinePassed?: boolean;
  canAwardKudos?: boolean;
  canToggleSpotlight?: boolean;
  showFileEditorIntegrityNotice?: boolean;
  integrityPreset?: string;
  syllabusWarnings?: SyllabusViolationItem[];
}) {
  const crownsHtml = efficiencyCrowns
    ? html`
        ${
          efficiencyCrowns.speedCrown
            ? html`<span
                class="sh-crown-chip sh-crown-speed ${
                  efficiencyCrowns.speedCrown.userId === resLocals.user.id ? 'sh-crown-mine' : ''
                }"
                dir="rtl"
                title="سریع‌ترین کد: ${efficiencyCrowns.speedCrown.displayName} (${efficiencyCrowns.speedCrown.metricLabel})"
              >
                <i class="bi bi-speedometer2" aria-hidden="true"></i>
                <span class="sh-crown-label">سریع‌ترین کد:</span>
                <span class="sh-crown-owner"
                  >${
                    efficiencyCrowns.speedCrown.userId === resLocals.user.id
                      ? 'شما'
                      : efficiencyCrowns.speedCrown.displayName
                  }</span
                >
                <bdi dir="ltr" class="sh-crown-metric"
                  >(${efficiencyCrowns.speedCrown.metricLabel})</bdi
                >
              </span>`
            : ''
        }
        ${
          efficiencyCrowns.memoryCrown
            ? html`<span
                class="sh-crown-chip sh-crown-memory ${
                  efficiencyCrowns.memoryCrown.userId === resLocals.user.id ? 'sh-crown-mine' : ''
                }"
                dir="rtl"
                title="کم‌مصرف‌ترین حافظه: ${efficiencyCrowns.memoryCrown.displayName} (${efficiencyCrowns.memoryCrown.metricLabel})"
              >
                <i class="bi bi-memory" aria-hidden="true"></i>
                <span class="sh-crown-label">کم‌مصرف‌ترین حافظه:</span>
                <span class="sh-crown-owner"
                  >${
                    efficiencyCrowns.memoryCrown.userId === resLocals.user.id
                      ? 'شما'
                      : efficiencyCrowns.memoryCrown.displayName
                  }</span
                >
                <bdi dir="ltr" class="sh-crown-metric"
                  >(${efficiencyCrowns.memoryCrown.metricLabel})</bdi
                >
              </span>`
            : ''
        }
        ${
          efficiencyCrowns.cleanCrown
            ? html`<span
                class="sh-crown-chip sh-crown-clean ${
                  efficiencyCrowns.cleanCrown.userId === resLocals.user.id ? 'sh-crown-mine' : ''
                }"
                dir="rtl"
                title="تمیزترین کد: ${efficiencyCrowns.cleanCrown.displayName} (${efficiencyCrowns.cleanCrown.metricLabel})"
              >
                <i class="bi bi-code-square" aria-hidden="true"></i>
                <span class="sh-crown-label">تمیزترین کد:</span>
                <span class="sh-crown-owner"
                  >${
                    efficiencyCrowns.cleanCrown.userId === resLocals.user.id
                      ? 'شما'
                      : efficiencyCrowns.cleanCrown.displayName
                  }</span
                >
                <bdi dir="ltr" class="sh-crown-metric"
                  >(${efficiencyCrowns.cleanCrown.metricLabel})</bdi
                >
              </span>`
            : ''
        }
      `
    : '';

  const firstBloodChipHtml = showFirstBloodBadge
    ? firstBloodOwner && firstBloodOwner.userId === resLocals.user.id
      ? html`<span class="sh-fb-mine-chip" dir="rtl">
          <i class="bi bi-lightning-fill" aria-hidden="true"></i>
          <bdi dir="ltr" class="sh-en-term">First Blood</bdi>
          <span>: شما!</span>
        </span>`
      : firstBloodOwner
        ? html`<span class="sh-fb-claimed-chip" dir="rtl">
            <i class="bi bi-trophy-fill text-warning" aria-hidden="true"></i>
            <bdi dir="ltr" class="sh-en-term">First Blood</bdi>
            <span>: ${firstBloodOwner.displayName}</span>
          </span>`
        : isFirstBloodPending
          ? html`<span
              class="sh-craft-pending-chip"
              dir="rtl"
              title="اولین حل کامل ثبت شده و در انتظار تایید خودکار کدنویسی در VS Code است"
            >
              <i class="bi bi-hourglass-split" aria-hidden="true"></i>
              <bdi dir="ltr" class="sh-en-term">First Blood</bdi>
              <span>: در انتظار تایید خودکار</span>
            </span>`
          : resLocals.assessment_instance.open && resLocals.authz_result.active
            ? html`<span class="sh-fb-open-chip" dir="rtl">
                <i class="bi bi-lightning-charge-fill" aria-hidden="true"></i>
                <span>شکار اول</span>
                (<bdi dir="ltr" class="sh-en-term">+${toPersianDigits(60)} XP</bdi>)
              </span>`
            : ''
    : '';

  const badgeGuideHtml =
    showFirstBloodBadge || Boolean(crownsHtml)
      ? html`<details class="sh-badge-guide-popover" dir="rtl">
          <summary title="راهنمای نشان‌های بالای سوال و شرایط ثبت رکورد">
            <i class="bi bi-question-circle" aria-hidden="true"></i>
          </summary>
          <div class="sh-badge-guide-body small">
            <div class="fw-bold mb-1">راهنمای نشان‌ها و شرایط رکورد زدن</div>
            <ul class="mb-0 ps-3 d-flex flex-column gap-1">
              <li>
                <strong><bdi dir="ltr">First Blood</bdi>:</strong> اولین نفری که سوال را با نمره
                کامل حل کند (+۶۰ XP).
              </li>
              <li>
                <strong>سریع‌ترین کد:</strong> کمترین زمان اجرای خالص بین حل‌کنندگان واجد شرایط.
              </li>
              <li>
                <strong>کم‌مصرف‌ترین حافظه:</strong> کمترین اوج حافظه هنگام اجرا (در صورت تفاوت
                معنادار).
              </li>
              <li>
                <strong>تمیزترین کد:</strong> پایین‌ترین امتیاز پیچیدگی و ساختار، بدون تذکرهای
                خوانایی (حداقل ۳ خط کد).
              </li>
              <li>
                <strong>شرط مشترک در تمرین‌های استاندارد:</strong> حل کامل، کدنویسی تدریجی واقعی در
                VS Code و رعایت کامل مباحث مجاز تمرین (سیلابس).
              </li>
            </ul>
          </div>
        </details>`
      : '';

  const questionContext =
    resLocals.assessment.type === 'Exam' ? 'student_exam' : 'student_homework';
  // TODO: support more tools
  // oxlint-disable-next-line typescript/no-unnecessary-condition
  const calculator = enabledTools.find((t) => t.tool === 'calculator');
  const regenerateAlert = userCanDeleteAssessmentInstance ? RegenerateInstanceAlert() : '';

  return PageLayout({
    resLocals,
    pageTitle: '',
    navContext: {
      type: 'student',
      page: 'assessment_instance',
    },
    options: {
      contentContainerClassName: independentScrolling ? 'question-page-layout' : '',
    },
    headContent: html`
      ${independentScrolling ? compiledStylesheetTag('questionLayout.css') : ''}
      <link href="${assetPath('stylesheets/student-engagement.css')}" rel="stylesheet" />
      <script defer src="${assetPath('javascripts/student-ux.js')}"></script>
      ${
        delightConfig
          ? html`<script defer src="${assetPath('javascripts/student-delight.js')}"></script>`
          : ''
      }
      ${
        spotlightSolutions.length > 0
          ? html`<script defer src="${assetPath('javascripts/student-phase3.js')}"></script>`
          : ''
      }
      <meta
        name="mathjax-fonts-path"
        content="${nodeModulesAssetPath('@mathjax/mathjax-newcm-font')}"
      />
      ${compiledScriptTag('question.ts')} ${calculator ? CalculatorDrawerHeadScripts() : ''}
      ${
        resLocals.assessment.type === 'Exam'
          ? html`
              ${compiledScriptTag('examTimeLimitCountdown.ts')}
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
              )}
            `
          : ''
      }
      <script defer src="${nodeModulesAssetPath('mathjax/tex-svg.js')}"></script>
      <script>
        document.urlPrefix = '${resLocals.urlPrefix}';
      </script>
      ${
        renderState?.variant == null
          ? ''
          : html`
              ${
                resLocals.question.type !== 'Freeform'
                  ? html`
                      <script src="${nodeModulesAssetPath('lodash/lodash.min.js')}"></script>
                      <script src="${assetPath('javascripts/require.js')}"></script>
                      <script src="${assetPath('localscripts/question.js')}"></script>
                      <script src="${assetPath('localscripts/questionCalculation.js')}"></script>
                    `
                  : ''
              }
              ${unsafeHtml(renderState.extraHeadersHtml)}
            `
      }
    `,
    preContent: html`
      ${
        userCanDeleteAssessmentInstance
          ? RegenerateInstanceModal({ csrfToken: resLocals.__csrf_token })
          : ''
      }
    `,
    postContent: calculator
      ? CalculatorDrawer({
          storageKey: `calculator-${resLocals.assessment.uuid}-${resLocals.assessment_instance.id}`,
          features:
            CALCULATOR_PRESETS[
              CalculatorSettingsSchema.parse(calculator.settings).type ?? 'advanced'
            ],
        })
      : '',
    content: html`
      ${independentScrolling ? '' : regenerateAlert}
      <div class="row question-page-row">
        <div
          class="col-lg-9 col-sm-12 question-page-question"
          ${independentScrolling ? html`role="region" aria-label="Question" tabindex="0"` : ''}
        >
          ${independentScrolling ? regenerateAlert : ''}
          ${
            stepperQuestions.length > 1
              ? html`
                  <nav class="sh-q-topbar mb-3" aria-label="ناوبری سوالات سری">
                    <div class="sh-q-topbar-pills">
                      ${stepperQuestions.map((item) => {
                        const stepClass = [
                          'sh-q-topbar-pill',
                          item.isCurrent ? 'is-current' : '',
                          item.isSolved ? 'is-solved' : '',
                          item.isPartial ? 'is-partial' : '',
                          item.isLocked ? 'is-locked' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        return item.isLocked
                          ? html`<span class="${stepClass}" title="سوال قفل‌شده">
                              <i class="bi bi-lock-fill" aria-hidden="true"></i>
                              <span>${item.questionNumber}</span>
                            </span>`
                          : html`<a
                              href="${resLocals.urlPrefix}/instance_question/${item.instanceQuestionId}/"
                              class="${stepClass}"
                              ${item.isCurrent ? html`aria-current="step"` : ''}
                              title="سوال ${item.questionNumber}"
                            >
                              ${
                                item.isSolved && !item.isCurrent
                                  ? html`<i class="bi bi-check-circle-fill" aria-hidden="true"></i>`
                                  : ''
                              }
                              <span>${item.questionNumber}</span>
                            </a>`;
                      })}
                    </div>
                    <div
                      class="d-flex flex-wrap align-items-center gap-2 small text-body-secondary"
                    >
                      ${firstBloodChipHtml} ${crownsHtml} ${badgeGuideHtml}
                      <span class="badge sh-chip-neutral sh-tabular">
                        ${toPersianDigits(stepperQuestions.filter((q) => q.isSolved).length)} از
                        ${toPersianDigits(stepperQuestions.length)} کامل
                      </span>
                      <span class="d-none d-xl-inline-flex align-items-center gap-1">
                        <span>میانبر:</span>
                        <kbd dir="ltr">Alt + ← / →</kbd>
                      </span>
                    </div>
                  </nav>
                `
              : showFirstBloodBadge || Boolean(efficiencyCrowns)
                ? html`
                    <div class="d-flex flex-wrap align-items-center justify-content-end gap-2 mb-2">
                      ${firstBloodChipHtml} ${crownsHtml} ${badgeGuideHtml}
                    </div>
                  `
                : ''
          }
          ${
            syllabusWarnings.length > 0
              ? html`
                  <div class="alert alert-warning mb-3 small" role="status" dir="rtl">
                    <div class="fw-bold d-flex align-items-center gap-2 mb-1">
                      <i class="bi bi-exclamation-triangle-fill" aria-hidden="true"></i>
                      <span>توجه درباره مباحث این تمرین</span>
                    </div>
                    <div>
                      در کد شما از
                      ${syllabusWarnings
                        .map((w) => `${w.label} (خط ${toPersianDigits(w.line)})`)
                        .join('، ')}
                      استفاده شده که خارج از مباحث تعیین‌شده برای این سوال است. نمره شما ثبت شده، اما
                      بهتر است راه‌حل را فقط با مباحث تدریس‌شده بنویسید (این مورد برای کادر آموزشی نیز
                      نمایش داده می‌شود).
                    </div>
                  </div>
                `
              : ''
          }
          ${
            efficiencyComparison || craftStatus
              ? html`
                  <div class="sh-code-craft-card mb-3" dir="rtl">
                    <div
                      class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2"
                    >
                      <span class="fw-bold small d-flex align-items-center gap-2 text-body">
                        <i class="bi bi-speedometer2 text-success" aria-hidden="true"></i>
                        <span>عملکرد و خوانایی کد</span>
                      </span>
                      ${
                        craftStatus
                          ? craftStatus.status === 'verified'
                            ? html`<span
                                class="sh-verified-craft-chip"
                                title="تشخیص خودکار سامانه: حل کامل در محیط VS Code همراه با رعایت مباحث مجاز"
                              >
                                <i class="bi bi-patch-check-fill" aria-hidden="true"></i>
                                <span>کدنویسی در VS Code تأیید شد (+۲۵ XP)</span>
                              </span>`
                            : craftStatus.status === 'pending'
                              ? html`<span
                                  class="sh-craft-pending-chip"
                                  title="روند کدنویسی شما به‌صورت خودکار ظرف حدود ۲ دقیقه بررسی می‌شود"
                                >
                                  <i class="bi bi-hourglass-split" aria-hidden="true"></i>
                                  <span>در انتظار بررسی خودکار (~۲ دقیقه)</span>
                                </span>`
                              : html`<span
                                  class="sh-craft-ineligible-chip"
                                  title="${craftStatus.reasonFa ?? ''}"
                                >
                                  <i class="bi bi-info-circle" aria-hidden="true"></i>
                                  <span>نشان VS Code فعال نشد</span>
                                </span>`
                          : ''
                      }
                    </div>
                    ${
                      craftStatus
                        ? html`
                            <div class="sh-eligibility-strip mb-2">
                              <span class="sh-elig-item is-pass">
                                <i class="bi bi-check-circle-fill" aria-hidden="true"></i>
                                <span>حل کامل ۱۰۰٪</span>
                              </span>
                              <span
                                class="sh-elig-item ${syllabusWarnings.length === 0 ? 'is-pass' : 'is-fail'}"
                              >
                                <i
                                  class="bi ${syllabusWarnings.length === 0 ? 'bi-check-circle-fill' : 'bi-x-circle-fill'}"
                                  aria-hidden="true"
                                ></i>
                                <span>رعایت سیلابس</span>
                              </span>
                              <span
                                class="sh-elig-item ${
                                  craftStatus.status === 'verified'
                                    ? 'is-pass'
                                    : craftStatus.status === 'pending' ||
                                        craftStatus.reasonCode === 'review_flagged'
                                      ? 'is-pending'
                                      : craftStatus.reasonCode === 'syllabus_violation'
                                        ? 'is-neutral'
                                        : 'is-fail'
                                }"
                              >
                                <i
                                  class="bi ${
                                    craftStatus.status === 'verified'
                                      ? 'bi-check-circle-fill'
                                      : craftStatus.status === 'pending' ||
                                          craftStatus.reasonCode === 'review_flagged'
                                        ? 'bi-hourglass-split'
                                        : craftStatus.reasonCode === 'syllabus_violation'
                                          ? 'bi-dash-circle'
                                          : 'bi-x-circle-fill'
                                  }"
                                  aria-hidden="true"
                                ></i>
                                <span>
                                  ${
                                    craftStatus.reasonCode === 'review_flagged'
                                      ? 'در دست بررسی کادر آموزشی'
                                      : 'نگارش تدریجی در VS Code'
                                  }
                                </span>
                              </span>
                              ${
                                craftStatus.requiresCraftForCrowns
                                  ? html`<span
                                      class="sh-elig-item ${
                                        craftStatus.status === 'verified'
                                          ? 'is-pass'
                                          : craftStatus.status === 'pending' ||
                                              craftStatus.reasonCode === 'review_flagged'
                                            ? 'is-pending'
                                            : 'is-fail'
                                      }"
                                    >
                                      <i
                                        class="bi ${
                                          craftStatus.status === 'verified'
                                            ? 'bi-trophy-fill'
                                            : craftStatus.status === 'pending' ||
                                                craftStatus.reasonCode === 'review_flagged'
                                              ? 'bi-hourglass-split'
                                              : 'bi-lock-fill'
                                        }"
                                        aria-hidden="true"
                                      ></i>
                                      <span>صلاحیت رکوردهای بالای سوال</span>
                                    </span>`
                                  : ''
                              }
                            </div>
                            ${
                              craftStatus.status !== 'verified' && craftStatus.reasonFa
                                ? html`<div
                                    class="sh-craft-guidance-box is-${craftStatus.tone} mb-2 small"
                                  >
                                    <div>
                                      <i
                                        class="bi ${
                                          craftStatus.tone === 'warning'
                                            ? 'bi-exclamation-circle'
                                            : craftStatus.tone === 'info'
                                              ? 'bi-hourglass-split'
                                              : 'bi-info-circle'
                                        } me-1"
                                        aria-hidden="true"
                                      ></i>
                                      <span>${craftStatus.reasonFa}</span>
                                    </div>
                                    ${
                                      craftStatus.actionFa
                                        ? html`<div class="sh-craft-guidance-action mt-1">
                                            <strong>راه اصلاح:</strong> ${craftStatus.actionFa}
                                          </div>`
                                        : ''
                                    }
                                  </div>`
                                : ''
                            }
                          `
                        : ''
                    }
                    ${
                      efficiencyComparison &&
                      efficiencyComparison.beatsCrownButIneligible.length > 0 &&
                      craftStatus?.status !== 'verified'
                        ? html`<div class="alert alert-light border py-2 px-3 small mb-2">
                            <i class="bi bi-info-circle text-primary me-1" aria-hidden="true"></i>
                            ${(() => {
                              const axisNames = efficiencyComparison.beatsCrownButIneligible
                                .map((ax) =>
                                  ax === 'speed'
                                    ? 'سرعت اجرا'
                                    : ax === 'memory'
                                      ? 'مصرف حافظه'
                                      : 'تمیزی کد',
                                )
                                .join(' و ');
                              const blockerText =
                                craftStatus?.reasonCode === 'syllabus_violation'
                                  ? 'استفاده از ساختارهای خارج از مباحث مجاز تمرین'
                                  : craftStatus?.reasonCode === 'review_flagged'
                                    ? 'قرار داشتن ارسال در صف بررسی کادر آموزشی'
                                    : craftStatus?.status === 'pending'
                                      ? 'در انتظار تکمیل بررسی خودکار نگارش در VS Code'
                                      : 'تأیید نشدن روند نگارش تدریجی در VS Code';
                              return `امتیاز شما در محور «${axisNames}» به حد رکورد کلاس رسیده، اما به دلیل ${blockerText} در تاج‌های بالای سوال ثبت نشده است.`;
                            })()}
                          </div>`
                        : ''
                    }
                    ${
                      efficiencyComparison
                        ? html`
                            <div class="row g-2 small">
                              <div class="col-md-4">
                                <div class="sh-craft-metric">
                                  <div
                                    class="text-body-secondary mb-1"
                                    title="زمان اجرای خالص کد شما در تست‌ها (بدون سربار راه‌اندازی گریدر)"
                                  >
                                    <i class="bi bi-speedometer2 me-1" aria-hidden="true"></i>سرعت
                                    اجرا
                                  </div>
                                  <div class="fw-bold sh-tabular" dir="ltr">
                                    ${
                                      efficiencyComparison.runtimeMs !== null
                                        ? toPersianDigits(
                                            formatRuntimeMs(efficiencyComparison.runtimeMs),
                                          )
                                        : 'در انتظار گریدر'
                                    }
                                  </div>
                                  ${
                                    efficiencyComparison.speedBeatsPerc !== null
                                      ? html`<div
                                          class="text-success mt-1"
                                          style="font-size: 0.74rem;"
                                        >
                                          سریع‌تر از
                                          ${toPersianDigits(efficiencyComparison.speedBeatsPerc)}٪
                                          از
                                          ${toPersianDigits(efficiencyComparison.speedCohortCount)}
                                          حل‌کننده
                                          ${
                                            efficiencyComparison.speedRank !== null
                                              ? html` (رتبه
                                                ${toPersianDigits(efficiencyComparison.speedRank)})`
                                              : ''
                                          }
                                        </div>`
                                      : efficiencyComparison.speedIsBaselineTier
                                        ? html`<div
                                            class="text-body-secondary mt-1"
                                            style="font-size: 0.74rem;"
                                          >
                                            سرعت همه حل‌کنندگان تقریباً یکسان است؛ برای سرعت تاج تعریف
                                            نمی‌شود.
                                          </div>`
                                        : ''
                                  }
                                  ${
                                    efficiencyComparison.speedMedianMs !== null ||
                                    efficiencyComparison.speedBestMs !== null
                                      ? html`<div class="sh-eff-gap-line mt-1 text-body-secondary">
                                          ${
                                            efficiencyComparison.speedMedianMs !== null
                                              ? html`<span
                                                  >میانه:
                                                  <bdi dir="ltr"
                                                    >${toPersianDigits(formatRuntimeMs(efficiencyComparison.speedMedianMs))}</bdi
                                                  ></span
                                                >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.speedBestMs !== null
                                              ? html` ·
                                                  <span
                                                    >رکورد کلاس:
                                                    <bdi dir="ltr"
                                                      >${toPersianDigits(formatRuntimeMs(efficiencyComparison.speedBestMs))}</bdi
                                                    ></span
                                                  >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.isSpeedCrownHolder
                                              ? html`<div class="text-success fw-semibold mt-1">
                                                  شما رکورددار فعلی
                                                  هستید${
                                                    efficiencyComparison.speedMarginOverSecondMs !==
                                                      null &&
                                                    efficiencyComparison.speedMarginOverSecondMs > 0
                                                      ? html` (<bdi dir="ltr"
                                                            >${toPersianDigits(formatRuntimeMs(efficiencyComparison.speedMarginOverSecondMs))}</bdi
                                                          >
                                                          سریع‌تر از نفر دوم)`
                                                      : ''
                                                  }
                                                </div>`
                                              : efficiencyComparison.speedGapToCrownMs !== null
                                                ? html`<div class="text-body mt-1">
                                                    فاصله تا رکورد:
                                                    <bdi dir="ltr"
                                                      >${toPersianDigits(formatRuntimeMs(efficiencyComparison.speedGapToCrownMs))}</bdi
                                                    >
                                                  </div>`
                                                : ''
                                          }
                                        </div>`
                                      : ''
                                  }
                                  ${
                                    efficiencyComparison.speedHistogram &&
                                    efficiencyComparison.speedHistogram.length > 0
                                      ? html`
                                          <div
                                            class="sh-eff-hist mt-2"
                                            dir="ltr"
                                            aria-label="نمودار توزیع زمان اجرا در کلاس"
                                          >
                                            ${efficiencyComparison.speedHistogram.map(
                                              (bin) =>
                                                html`<span
                                                  class="sh-eff-hist-bar ${bin.isUserBin ? 'is-user' : ''}"
                                                  style="height: ${bin.heightPerc}%;"
                                                  title="${bin.rangeLabel} (${toPersianDigits(bin.count)} نفر)"
                                                ></span>`,
                                            )}
                                          </div>
                                        `
                                      : ''
                                  }
                                </div>
                              </div>
                              <div class="col-md-4">
                                <div class="sh-craft-metric">
                                  <div
                                    class="text-body-secondary mb-1"
                                    title="اوج حافظه تخصیص‌یافته هنگام اجرای کد شما (با tracemalloc)"
                                  >
                                    <i class="bi bi-memory me-1" aria-hidden="true"></i>مصرف حافظه
                                  </div>
                                  <div class="fw-bold sh-tabular" dir="ltr">
                                    ${
                                      efficiencyComparison.peakMemoryKb !== null
                                        ? toPersianDigits(
                                            formatMemoryKb(efficiencyComparison.peakMemoryKb),
                                          )
                                        : '—'
                                    }
                                  </div>
                                  ${
                                    efficiencyComparison.memoryBeatsPerc !== null
                                      ? html`<div
                                          class="text-info mt-1"
                                          style="font-size: 0.74rem;"
                                        >
                                          بهینه‌تر از
                                          ${toPersianDigits(efficiencyComparison.memoryBeatsPerc)}٪
                                          کلاس
                                          ${
                                            efficiencyComparison.memoryRank !== null
                                              ? html` (رتبه
                                                ${toPersianDigits(efficiencyComparison.memoryRank)}
                                                از
                                                ${toPersianDigits(efficiencyComparison.memoryCohortCount)})`
                                              : ''
                                          }
                                        </div>`
                                      : efficiencyComparison.memoryIsBaselineTier
                                        ? html`<div
                                            class="text-body-secondary mt-1"
                                            style="font-size: 0.74rem;"
                                          >
                                            مصرف حافظه همه حل‌کنندگان تقریباً یکسان است؛ در این سوال
                                            تاج حافظه تعریف نمی‌شود.
                                          </div>`
                                        : ''
                                  }
                                  ${
                                    efficiencyComparison.memoryMedianKb !== null ||
                                    efficiencyComparison.memoryBestKb !== null
                                      ? html`<div class="sh-eff-gap-line mt-1 text-body-secondary">
                                          ${
                                            efficiencyComparison.memoryMedianKb !== null
                                              ? html`<span
                                                  >میانه:
                                                  <bdi dir="ltr"
                                                    >${toPersianDigits(formatMemoryKb(efficiencyComparison.memoryMedianKb))}</bdi
                                                  ></span
                                                >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.memoryBestKb !== null
                                              ? html` ·
                                                  <span
                                                    >رکورد کلاس:
                                                    <bdi dir="ltr"
                                                      >${toPersianDigits(formatMemoryKb(efficiencyComparison.memoryBestKb))}</bdi
                                                    ></span
                                                  >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.isMemoryCrownHolder
                                              ? html`<div class="text-info fw-semibold mt-1">
                                                  شما رکورددار حافظه هستید
                                                </div>`
                                              : efficiencyComparison.memoryGapToCrownKb !== null &&
                                                  efficiencyComparison.memoryGapToCrownKb > 0
                                                ? html`<div class="text-body mt-1">
                                                    فاصله تا رکورد:
                                                    <bdi dir="ltr"
                                                      >${toPersianDigits(formatMemoryKb(efficiencyComparison.memoryGapToCrownKb))}</bdi
                                                    >
                                                  </div>`
                                                : ''
                                          }
                                        </div>`
                                      : ''
                                  }
                                </div>
                              </div>
                              <div class="col-md-4">
                                <div class="sh-craft-metric">
                                  <div
                                    class="d-flex align-items-center justify-content-between mb-1"
                                  >
                                    <span class="text-body-secondary"
                                      ><i class="bi bi-code-square me-1" aria-hidden="true"></i
                                      >ساختار و تمیزی کد</span
                                    >
                                    <span
                                      class="badge ${
                                        efficiencyComparison.craftQuality === 'excellent'
                                          ? 'bg-success-subtle text-success-emphasis'
                                          : efficiencyComparison.craftQuality === 'refactor'
                                            ? 'bg-warning-subtle text-warning-emphasis'
                                            : 'bg-info-subtle text-info-emphasis'
                                      }"
                                    >
                                      ${efficiencyComparison.craftLabelFa}
                                    </span>
                                  </div>
                                  <div class="fw-semibold sh-tabular" dir="ltr">
                                    ${
                                      efficiencyComparison.sloc !== null
                                        ? `${toPersianDigits(efficiencyComparison.sloc)} SLOC`
                                        : ''
                                    }
                                    ${
                                      efficiencyComparison.cyclomaticComplexity !== null
                                        ? ` · CC ${toPersianDigits(efficiencyComparison.cyclomaticComplexity)}`
                                        : ''
                                    }
                                    ${
                                      efficiencyComparison.maxNestingDepth !== null
                                        ? ` · عمق ${toPersianDigits(efficiencyComparison.maxNestingDepth)}`
                                        : ''
                                    }
                                  </div>
                                  ${
                                    efficiencyComparison.myCleanScore !== null
                                      ? html`<div class="sh-eff-gap-line mt-1 text-body-secondary">
                                          <span
                                            >امتیاز ساختار شما:
                                            <strong
                                              >${toPersianDigits(efficiencyComparison.myCleanScore)}</strong
                                            ></span
                                          >
                                          ${
                                            efficiencyComparison.bestCleanScore !== null
                                              ? html` ·
                                                  <span
                                                    >رکورد کلاس:
                                                    <strong
                                                      >${toPersianDigits(efficiencyComparison.bestCleanScore)}</strong
                                                    ></span
                                                  >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.cleanRank !== null &&
                                            efficiencyComparison.cleanCohortCount > 0
                                              ? html` ·
                                                  <span
                                                    >رتبه
                                                    ${toPersianDigits(efficiencyComparison.cleanRank)}
                                                    از
                                                    ${toPersianDigits(efficiencyComparison.cleanCohortCount)}</span
                                                  >`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.cleanScoreBreakdown
                                              ? html`<div style="font-size: 0.69rem;">
                                                  (پیچیدگی
                                                  ${toPersianDigits(efficiencyComparison.cleanScoreBreakdown.ccTerm)}
                                                  + عمق
                                                  ${toPersianDigits(efficiencyComparison.cleanScoreBreakdown.nestingTerm)}
                                                  + طول
                                                  ${toPersianDigits(efficiencyComparison.cleanScoreBreakdown.slocTerm)}${efficiencyComparison.cleanScoreBreakdown.stylePenaltyTerm > 0 ? ` + خوانایی ${toPersianDigits(efficiencyComparison.cleanScoreBreakdown.stylePenaltyTerm)}` : ''}${efficiencyComparison.cleanScoreBreakdown.kudosBonus > 0 ? ` − تحسین ${toPersianDigits(efficiencyComparison.cleanScoreBreakdown.kudosBonus)}` : ''}
                                                  — کمتر بهتر)
                                                </div>`
                                              : ''
                                          }
                                          ${
                                            efficiencyComparison.cleanIneligibleTooShort
                                              ? html`<div class="text-warning-emphasis mt-1">
                                                  کدهای کمتر از ۳ خط در رقابت تمیزترین کد حساب
                                                  نمی‌شوند.
                                                </div>`
                                              : efficiencyComparison.isCleanCrownHolder
                                                ? html`<div class="text-success fw-semibold mt-1">
                                                    شما رکورددار تمیزترین کد هستید
                                                  </div>`
                                                : efficiencyComparison.cleanGapToCrown !== null &&
                                                    efficiencyComparison.cleanGapToCrown > 0
                                                  ? html`<div class="text-body mt-1">
                                                      فاصله تا رکورد تمیزی:
                                                      ${toPersianDigits(efficiencyComparison.cleanGapToCrown)}
                                                      امتیاز
                                                    </div>`
                                                  : ''
                                          }
                                        </div>`
                                      : ''
                                  }
                                  ${
                                    efficiencyComparison.codeHints.length > 0
                                      ? html`<ul class="sh-eff-hints list-unstyled mb-0 mt-1">
                                          ${efficiencyComparison.codeHints.map(
                                            (hint) => html`<li>• ${hint}</li>`,
                                          )}
                                        </ul>`
                                      : html`<div
                                          class="text-body-secondary mt-1"
                                          style="font-size: 0.72rem;"
                                        >
                                          ${efficiencyComparison.craftHintFa}
                                        </div>`
                                  }
                                </div>
                              </div>
                            </div>
                            ${
                              efficiencyComparison.nextActionHintFa
                                ? html`<div class="sh-eff-delta mt-2 small text-primary-emphasis">
                                    <i class="bi bi-signpost-split me-1" aria-hidden="true"></i>
                                    <span>${efficiencyComparison.nextActionHintFa}</span>
                                  </div>`
                                : ''
                            }
                            ${
                              efficiencyComparison.personalImprovement
                                ? html`<div class="sh-eff-delta mt-2 small text-body-secondary">
                                    <i
                                      class="bi bi-graph-up-arrow text-success me-1"
                                      aria-hidden="true"
                                    ></i>
                                    ${
                                      efficiencyComparison.personalImprovement.runtimeGainPerc !==
                                        null &&
                                      efficiencyComparison.personalImprovement.prevRuntimeMs !==
                                        null &&
                                      efficiencyComparison.personalImprovement.bestRuntimeMs !==
                                        null
                                        ? html`<span>
                                            بهترین ارسال شما
                                            ${toPersianDigits(efficiencyComparison.personalImprovement.runtimeGainPerc)}٪
                                            سریع‌تر از اولین ارسال قبول‌شده است (<span dir="ltr"
                                              >${toPersianDigits(formatRuntimeMs(efficiencyComparison.personalImprovement.prevRuntimeMs))}</span
                                            >
                                            →
                                            <span dir="ltr"
                                              >${toPersianDigits(formatRuntimeMs(efficiencyComparison.personalImprovement.bestRuntimeMs))}</span
                                            >).
                                          </span>`
                                        : efficiencyComparison.personalImprovement
                                              .nestingReducedBy !== null
                                          ? html`<span>
                                              عمق تودرتویی کد نسبت به اولین ارسال قبول‌شده
                                              ${toPersianDigits(efficiencyComparison.personalImprovement.nestingReducedBy)}
                                              پله کمتر شد.
                                            </span>`
                                          : ''
                                    }
                                  </div>`
                                : ''
                            }
                            <details class="mt-2 small text-body-secondary">
                              <summary style="cursor: pointer;">
                                قوانین رکورد زدن (ارسال مجدد به نمره و رکورد قبلی آسیب نمی‌زند)
                              </summary>
                              <div class="mt-1 ps-3">
                                سامانه همیشه <strong>بهترین ارسال ۱۰۰٪</strong> شما را حفظ می‌کند، پس
                                می‌توانید با خیال راحت کدتان را بهینه‌تر و خواناتر کنید. تاج هر محور
                                از میان حل‌کنندگان واجد شرایط (حداقل ۳ نفر، دارای نشان کدنویسی در VS
                                Code و بدون ساختار خارج از سیلابس در تمرین‌های استاندارد) انتخاب می‌شود
                                و در تساوی‌ها ارسال زودتر برنده است.
                              </div>
                            </details>
                          `
                        : ''
                    }
                  </div>
                `
              : ''
          }
          ${
            instanceKudos.length > 0
              ? html`
                  <div class="sh-kudos-banner mb-3">
                    ${instanceKudos.map((k) => {
                      const labelFa =
                        k.kudosType === 'clean_code' ? 'کد تمیز و خوانا' : 'راه‌حل خلاقانه';
                      return html`
                        <div
                          class="d-flex flex-wrap align-items-center justify-content-between gap-2 py-1"
                        >
                          <div class="small">
                            <div class="d-flex flex-wrap align-items-center gap-2">
                              <i class="bi bi-patch-check-fill text-warning" aria-hidden="true"></i>
                              <strong class="text-body">تحسین توسط ${k.awarderDisplayName}</strong>
                              <span
                                class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle"
                              >
                                ${labelFa}
                              </span>
                            </div>
                            ${
                              k.note
                                ? html`<div class="mt-1 text-body">
                                    <span class="text-body-secondary">دلیل تحسین:</span> ${k.note}
                                  </div>`
                                : ''
                            }
                          </div>
                          ${
                            canToggleSpotlight
                              ? html`
                                  <div class="d-flex flex-column align-items-end">
                                    <form method="POST" class="d-inline-flex align-items-center">
                                      <input
                                        type="hidden"
                                        name="__csrf_token"
                                        value="${resLocals.__csrf_token}"
                                      />
                                      <input
                                        type="hidden"
                                        name="__action"
                                        value="toggle_spotlight_opt_in"
                                      />
                                      <input type="hidden" name="kudos_id" value="${k.kudosId}" />
                                      <input
                                        type="hidden"
                                        name="opt_in"
                                        value="${k.studentSpotlightOptIn ? 'false' : 'true'}"
                                      />
                                      <button
                                        type="submit"
                                        class="btn btn-xs ${
                                          k.studentSpotlightOptIn
                                            ? 'btn-success'
                                            : 'btn-outline-secondary'
                                        }"
                                      >
                                        <i
                                          class="bi ${
                                            k.studentSpotlightOptIn ? 'bi-eye-fill' : 'bi-eye'
                                          } me-1"
                                          aria-hidden="true"
                                        ></i>
                                        ${
                                          assessmentDeadlinePassed
                                            ? k.studentSpotlightOptIn
                                              ? 'در راه‌حل‌های برگزیده نمایش داده می‌شود'
                                              : 'اجازه نمایش در راه‌حل‌های برگزیده'
                                            : k.studentSpotlightOptIn
                                              ? 'اجازه نمایش پس از پایان مهلت ثبت شد'
                                              : 'اجازه نمایش کد پس از پایان مهلت تکلیف'
                                        }
                                      </button>
                                    </form>
                                    ${
                                      !assessmentDeadlinePassed
                                        ? html`<div
                                            class="text-body-secondary mt-1"
                                            style="font-size: 0.72rem;"
                                          >
                                            کد شما تا پایان مهلت تکلیف به هیچ دانشجویی نشان داده
                                            نمی‌شود.
                                          </div>`
                                        : ''
                                    }
                                  </div>
                                `
                              : ''
                          }
                        </div>
                      `;
                    })}
                  </div>
                `
              : ''
          }
          ${
            resLocals.instance_question_info.question_access_mode === 'read_only_lockpoint'
              ? html`
                  <div class="alert alert-warning">
                    این سوال فقط-خواندنی است زیرا از مرحله عطف عبور کرده‌اید. می‌توانید پاسخ‌های قبلی
                    خود را مرور کنید اما امکان ثبت پاسخ جدید وجود ندارد.
                  </div>
                `
              : ''
          }
          ${
            showFileEditorIntegrityNotice
              ? html`
                  <div
                    id="fe-integrity-notice-wrap"
                    class="d-none mb-3"
                    data-integrity-preset="${integrityPreset}"
                    data-course-instance-id="${resLocals.course_instance.id}"
                    dir="rtl"
                  >
                    <div
                      id="fe-integrity-banner"
                      class="alert alert-info py-2 px-3 mb-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small d-none"
                      role="note"
                    >
                      <span>
                        <i class="bi bi-shield-check me-1" aria-hidden="true"></i>
                        ${
                          integrityPreset === 'local_ide_allowed'
                            ? 'استفاده از IDE شخصی در این تمرین مجاز است؛ نسخه‌های ارسالی شما برای ثبت روند پیشرفت ذخیره می‌شوند.'
                            : integrityPreset === 'ai_assisted_allowed'
                              ? 'استفاده از دستیار هوشمند در این تمرین مجاز است؛ حتماً منطق کد ارسالی را کاملاً درک و آزمایش کنید.'
                              : 'برای حفظ اصالت علمی کلاس، کد ارسالی شما از نظر روند نگارش و تشابه ساختاری بررسی می‌شود.'
                        }
                      </span>
                      <button
                        type="button"
                        id="fe-integrity-banner-dismiss"
                        class="btn btn-sm btn-outline-info py-0 px-2"
                      >
                        متوجه شدم
                      </button>
                    </div>
                    <div
                      id="fe-paste-nudge"
                      class="alert alert-warning py-2 px-3 mb-0 d-flex align-items-center justify-content-between gap-2 small d-none"
                      role="status"
                    >
                      <span id="fe-paste-nudge-text"></span>
                      <button
                        type="button"
                        id="fe-paste-nudge-close"
                        class="btn-close btn-sm"
                        aria-label="بستن"
                      ></button>
                    </div>
                  </div>
                `
              : ''
          }
          ${
            renderState?.variant == null
              ? html`
                  <div class="card mb-4">
                    <div class="card-header bg-primary text-white">
                      <h1>
                        ${QuestionTitle({
                          questionContext,
                          question: resLocals.question,
                          questionNumber: resLocals.instance_question_info.question_number,
                          showQuestionTitles: !!resLocals.assessment.show_question_titles,
                        })}
                      </h1>
                    </div>
                    <div class="card-body">
                      این سوال در زمان باز بودن ارزیابی مشاهده نشد، بنابراین نمونه‌ای برای آن تولید
                      نشده است.
                    </div>
                  </div>
                `
              : QuestionContainer({
                  resLocals,
                  questionContext,
                  questionCopyTargets,
                  showFooter: resLocals.assessment_instance.open,
                })
          }
          ${
            spotlightSolutions.length > 0
              ? html`
                  <div class="card mb-4 sh-spotlight-card">
                    <div class="card-header d-flex align-items-center justify-content-between">
                      <span class="fw-bold small d-flex align-items-center gap-2">
                        <i class="bi bi-stars text-warning" aria-hidden="true"></i>
                        <span>راه‌حل‌های برگزیده کلاس</span>
                      </span>
                      <span class="badge bg-body-tertiary text-body border sh-tabular">
                        ${toPersianDigits(spotlightSolutions.length)} راه‌حل
                      </span>
                    </div>
                    <div class="card-body">
                      <details>
                        <summary class="small fw-semibold text-primary" style="cursor: pointer;">
                          مشاهده ${toPersianDigits(spotlightSolutions.length)} کد تمیز و خلاقانه با
                          اجازه هم‌کلاسی‌ها
                        </summary>
                        <div class="d-flex flex-column gap-3 mt-3">
                          ${spotlightSolutions.map(
                            (sol) => html`
                              <div class="sh-spotlight-item border rounded p-3 bg-body-tertiary">
                                <div
                                  class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2"
                                >
                                  <div class="small d-flex flex-wrap align-items-center gap-2">
                                    <span class="fw-bold text-body">${sol.studentDisplayName}</span>
                                    <span
                                      class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle"
                                    >
                                      ${
                                        sol.kudosType === 'clean_code'
                                          ? 'کد تمیز و خوانا'
                                          : 'راه‌حل خلاقانه'
                                      }
                                    </span>
                                    <span class="text-body-secondary">
                                      تحسین توسط ${sol.awarderDisplayName}
                                    </span>
                                    <span class="text-body-secondary sh-en-term" dir="ltr">
                                      ${sol.fileName}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    class="btn btn-xs btn-outline-secondary"
                                    data-sh-copy-spotlight
                                  >
                                    کپی کد
                                  </button>
                                </div>
                                ${
                                  sol.note
                                    ? html`<div class="small text-body-secondary mb-2">
                                        دلیل تحسین: «${sol.note}»
                                      </div>`
                                    : ''
                                }
                                <pre
                                  dir="ltr"
                                  class="sh-pulse-code mb-0"
                                ><code>${sol.code}</code></pre>
                              </div>
                            `,
                          )}
                        </div>
                      </details>
                    </div>
                  </div>
                `
              : ''
          }
        </div>

        <div
          class="col-lg-3 col-sm-12 question-page-sidebar"
          ${independentScrolling ? html`role="region" aria-label="Question information" tabindex="0"` : ''}
        >
          ${
            resLocals.assessment.type === 'Exam'
              ? html`
                  <div class="card mb-4">
                    <div class="card-header bg-secondary">
                      <h2>
                        <a
                          class="text-white"
                          href="${resLocals.urlPrefix}/assessment_instance/${
                            resLocals.assessment_instance.id
                          }/"
                        >
                          ${resLocals.assessment_set.name} ${resLocals.assessment.number}
                        </a>
                      </h2>
                    </div>

                    <div class="card-body">
                      <div class="d-flex justify-content-center">
                        <a
                          class="btn btn-info"
                          href="${resLocals.urlPrefix}/assessment_instance/${
                            resLocals.assessment_instance.id
                          }/"
                        >
                          نمای کلی ارزیابی
                        </a>
                      </div>

                      ${
                        resLocals.assessment_instance.open &&
                        resLocals.assessment_instance_remaining_ms != null
                          ? html`
                              <div class="mt-3">
                                <div id="countdownProgress"></div>
                                <p class="mb-0">
                                  زمان باقی‌مانده: <span id="countdownDisplay"></span>
                                </p>
                              </div>
                            `
                          : ''
                      }
                    </div>
                  </div>
                `
              : AssessmentScorePanel({
                  urlPrefix: resLocals.urlPrefix,
                  assessment: resLocals.assessment,
                  assessment_set: resLocals.assessment_set,
                  assessment_instance: resLocals.assessment_instance,
                })
          }
          ${QuestionScorePanel({
            instance_question: resLocals.instance_question,
            assessment: resLocals.assessment,
            assessment_question: resLocals.assessment_question,
            question: resLocals.question,
            assessment_instance: resLocals.assessment_instance,
            instance_question_info: resLocals.instance_question_info,
            variant: renderState?.variant ?? undefined,
            authz_result: resLocals.authz_result,
            csrfToken: resLocals.__csrf_token,
            allowGradeLeftMs: renderState?.allowGradeLeftMs ?? 0,
          })}
          ${QuestionNavSideGroup({
            urlPrefix: resLocals.urlPrefix,
            assessmentInstanceId: resLocals.assessment_instance.id,
            prevInstanceQuestionId: resLocals.instance_question_info.prev_instance_question.id,
            nextInstanceQuestionId: resLocals.instance_question_info.next_instance_question.id,
            nextQuestionAccessMode:
              resLocals.instance_question_info.next_instance_question.question_access_mode,
            prevGroupRolePermissions: resLocals.prev_instance_question_role_permissions,
            nextGroupRolePermissions: resLocals.next_instance_question_role_permissions,
            advanceScorePerc: resLocals.instance_question_info.advance_score_perc,
            userGroupRoles: resLocals.group_info
              ? getRoleNamesForUser(resLocals.group_info, resLocals.user).join(', ')
              : null,
          })}
          ${
            questionStat && questionStat.attemptedCount >= 1
              ? html`
                  <div class="card mb-4">
                    <div
                      class="card-body py-2 px-3 d-flex align-items-center justify-content-between small"
                    >
                      <span class="text-body-secondary">نرخ حل کلاس</span>
                      <span
                        class="se-qstat-pill m-0 ${
                          questionStat.solveRatePerc >= 70
                            ? 'se-qstat-easy'
                            : questionStat.solveRatePerc >= 40
                              ? 'se-qstat-medium'
                              : 'se-qstat-hard'
                        }"
                      >
                        ${toPersianDigits(questionStat.solveRatePerc)}٪ •
                        ${toPersianDigits(questionStat.avgAttempts)} تلاش
                      </span>
                    </div>
                  </div>
                `
              : ''
          }
          ${
            nextUnlock && resLocals.assessment.type === 'Homework' && !resLocals.lockdown_browser
              ? html`
                  <div class="card mb-4 sh-next-unlock-sidebar">
                    <div class="card-body py-2 px-3">
                      <div class="d-flex align-items-center justify-content-between small mb-1">
                        <span class="fw-bold text-body">
                          <i
                            class="${nextUnlock.iconClass} me-1 text-primary"
                            aria-hidden="true"
                          ></i>
                          نزدیک‌ترین مدال بعدی
                        </span>
                        <bdi dir="ltr" class="badge sh-chip-primary sh-en-term sh-tabular">
                          +${toPersianDigits(nextUnlock.xpReward)} XP
                        </bdi>
                      </div>
                      <div class="small text-body-secondary mb-2">${nextUnlock.messageFa}</div>
                      <div class="d-flex align-items-center gap-2 mb-1">
                        <div class="progress flex-grow-1" style="height: 6px;">
                          <div
                            class="progress-bar sh-progress-brand"
                            style="width: ${nextUnlock.progressPerc}%"
                          ></div>
                        </div>
                        <span class="small text-body-secondary sh-tabular">
                          ${toPersianDigits(nextUnlock.currentValue)} از
                          ${toPersianDigits(nextUnlock.nextTarget)}
                        </span>
                      </div>
                      <div class="text-end">
                        <a
                          href="${resLocals.urlPrefix}/gradebook#tab-achievements"
                          class="small text-decoration-none"
                        >
                          همه مدال‌ها ←
                        </a>
                      </div>
                    </div>
                  </div>
                `
              : ''
          }
          ${
            canAwardKudos
              ? html`
                  <div class="card mb-4 sh-ta-kudos-admin">
                    <div class="card-header py-2">
                      <span class="fw-bold small d-flex align-items-center gap-1">
                        <i class="bi bi-patch-check-fill text-warning" aria-hidden="true"></i>
                        <span>تحسین توسط TA (TA Kudos)</span>
                      </span>
                    </div>
                    <div class="card-body p-3">
                      <form method="POST" class="d-flex flex-column gap-2">
                        <input
                          type="hidden"
                          name="__csrf_token"
                          value="${resLocals.__csrf_token}"
                        />
                        <input type="hidden" name="__action" value="award_ta_kudos" />
                        <label class="form-label small mb-0" for="sh-kudos-sub-select">
                          انتخاب ارسال
                        </label>
                        <select
                          id="sh-kudos-sub-select"
                          name="submission_id"
                          class="form-select form-select-sm"
                        >
                          ${(renderState?.submissions ?? []).map(
                            (sub, idx) => html`
                              <option value="${sub.id}">
                                #${toPersianDigits((renderState?.submissions.length ?? 0) - idx)} —
                                ${
                                  sub.score != null
                                    ? `${toPersianDigits(Math.round(sub.score * 100))}٪`
                                    : 'نمره‌نداده'
                                }
                              </option>
                            `,
                          )}
                        </select>
                        <label class="form-label small mb-0" for="sh-kudos-type-select">
                          نوع نشان
                        </label>
                        <select
                          id="sh-kudos-type-select"
                          name="kudos_type"
                          class="form-select form-select-sm"
                        >
                          <option value="clean_code">کد تمیز و خوانا</option>
                          <option value="creative_solution">راه‌حل خلاقانه</option>
                        </select>
                        <label class="form-label small mb-0" for="sh-kudos-note-input">
                          دلیل تحسین (برای دانشجو نمایش داده می‌شود)
                        </label>
                        <textarea
                          id="sh-kudos-note-input"
                          name="note"
                          rows="2"
                          minlength="3"
                          maxlength="300"
                          required
                          class="form-control form-control-sm"
                          placeholder="دلیل دقیق تحسین را بنویسید (مثلاً: خوانایی بالا، مدیریت دقیق حالت‌های مرزی و...)"
                        ></textarea>
                        <button type="submit" class="btn btn-primary btn-sm">
                          ثبت نشان تحسین (+۱۰۰ XP)
                        </button>
                      </form>
                      ${
                        instanceKudos.length > 0
                          ? html`
                              <div class="mt-2 pt-2 border-top d-flex flex-column gap-2">
                                ${instanceKudos.map(
                                  (k) => html`
                                    <form
                                      method="POST"
                                      class="d-flex align-items-start justify-content-between gap-2 small"
                                    >
                                      <input
                                        type="hidden"
                                        name="__csrf_token"
                                        value="${resLocals.__csrf_token}"
                                      />
                                      <input
                                        type="hidden"
                                        name="__action"
                                        value="revoke_ta_kudos"
                                      />
                                      <input type="hidden" name="kudos_id" value="${k.kudosId}" />
                                      <div class="text-wrap" style="min-width: 0;">
                                        <div class="fw-semibold">
                                          ${
                                            k.kudosType === 'clean_code'
                                              ? 'کد تمیز و خوانا'
                                              : 'راه‌حل خلاقانه'
                                          }
                                          <span class="text-body-secondary fw-normal">
                                            · ${k.awarderDisplayName}
                                          </span>
                                        </div>
                                        ${
                                          k.note
                                            ? html`<div class="text-body-secondary">${k.note}</div>`
                                            : ''
                                        }
                                      </div>
                                      <button
                                        type="submit"
                                        class="btn btn-xs btn-outline-danger flex-shrink-0"
                                      >
                                        حذف
                                      </button>
                                    </form>
                                  `,
                                )}
                              </div>
                            `
                          : ''
                      }
                    </div>
                  </div>
                `
              : ''
          }
          ${
            resLocals.assessment.allow_personal_notes
              ? PersonalNotesPanel({
                  fileList: resLocals.file_list,
                  context: 'question',
                  courseInstanceId: resLocals.course_instance.id,
                  assessment_instance: resLocals.assessment_instance,
                  authz_result: resLocals.authz_result,
                  variantId: renderState?.variant.id,
                  csrfToken: resLocals.__csrf_token,
                  lockdownBrowser: resLocals.lockdown_browser,
                })
              : ''
          }
          ${calculator ? CalculatorDrawerToggle() : ''}
          ${InstructorInfoPanel({
            course: resLocals.course,
            course_instance: resLocals.course_instance,
            assessment: resLocals.assessment,
            assessment_instance: resLocals.assessment_instance,
            instance_question: resLocals.instance_question,
            assignedGrader,
            lastGrader,
            question: resLocals.question,
            variant: renderState?.variant ?? undefined,
            instance_group: resLocals.instance_group,
            instance_group_uid_list: resLocals.instance_group_uid_list,
            instance_user: resLocals.instance_user,
            authz_data: resLocals.authz_data,
            question_is_shared: renderState?.question_is_shared ?? false,
            questionContext:
              resLocals.assessment.type === 'Exam' ? 'student_exam' : 'student_homework',
            csrfToken: resLocals.__csrf_token,
          })}
        </div>
      </div>
      ${
        delightConfig
          ? html`
              <script id="sh-delight-config" type="application/json">
                ${unsafeHtml(JSON.stringify(delightConfig).replaceAll('<', '\\u003c'))}
              </script>
            `
          : ''
      }
    `,
  });
}
