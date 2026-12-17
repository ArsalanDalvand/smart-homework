import { EncodedData } from '@prairielearn/browser-utils';
import { escapeHtml, html } from '@prairielearn/html';

import { Modal } from '../../components/Modal.js';
import { PageLayout } from '../../components/PageLayout.js';
import { assetPath, compiledScriptTag } from '../../lib/assets.js';
import type { UntypedResLocals } from '../../lib/res-locals.types.js';

function getIntegrityBannerText(preset: string): string {
  if (preset === 'local_ide_allowed') {
    return 'در این تمرین می‌توانید در ادیتور سیستم خودتان کد بزنید؛ نسخه‌های ذخیره‌شده برای بایگانی ثبت می‌شوند.';
  }
  if (preset === 'ai_assisted_allowed') {
    return 'استفاده از ابزارهای کمکی در این تمرین مجاز است؛ تاریخچه ذخیره‌سازی برای بررسی روند حل ثبت می‌شود.';
  }
  return 'تاریخچه ذخیره‌سازی فایل‌ها و آمار کلی ویرایش (بدون ذخیره متن کلیپ‌بورد) در این محیط ثبت می‌شود.';
}

export function Workspace({
  pageTitle,
  pageNote,
  navTitle,
  navTitleHref,
  showLogs,
  heartbeatIntervalSec,
  visibilityTimeoutSec,
  socketToken,
  integrityPreset = 'standard_homework',
  courseInstanceId = 'preview',
  expectedFiles = [],
  gradeSubmit = null,
  resLocals,
}: {
  pageTitle?: string;
  pageNote?: string;
  navTitle: string;
  navTitleHref: string;
  showLogs: boolean;
  heartbeatIntervalSec: number;
  visibilityTimeoutSec: number;
  socketToken: string;
  integrityPreset?: string;
  courseInstanceId?: string;
  expectedFiles?: string[];
  gradeSubmit?: { actionUrl: string; csrfToken: string; variantId: string } | null;
  resLocals: UntypedResLocals;
}) {
  const { workspace_id, urlPrefix, __csrf_token } = resLocals;
  const showStudentIntegrityNotice =
    resLocals.assessment != null &&
    !resLocals.authz_data?.authn_has_course_instance_permission_view;
  const primaryExpectedFile = expectedFiles[0] ?? '';

  return PageLayout({
    resLocals,
    pageTitle: pageTitle || 'محیط کاری ابری (VS Code)',
    navContext: {
      type: 'plain',
      page: 'workspace',
    },
    options: {
      fullWidth: true,
      fullHeight: true,
      pageNote,
      dataAttributes: {
        'socket-token': socketToken,
        'workspace-id': workspace_id,
        'csrf-token': __csrf_token,
        'heartbeat-interval-sec': heartbeatIntervalSec.toString(),
        'visibility-timeout-sec': visibilityTimeoutSec.toString(),
        'integrity-notice': showStudentIntegrityNotice ? 'true' : 'false',
        'integrity-preset': integrityPreset,
        'course-instance-id': courseInstanceId,
        'expected-files': expectedFiles.join(','),
      },
      enableNavbar: false,
      contentPadding: false,
    },
    headContent: html`
      <link href="${assetPath('stylesheets/workspace.css')}" rel="stylesheet" />
      ${compiledScriptTag('workspaceClient.ts')}
      ${
        resLocals.assessment?.type === 'Exam' && resLocals.assessment_instance_remaining_ms
          ? html`${compiledScriptTag('examTimeLimitCountdown.ts')}
            ${EncodedData(
              {
                serverRemainingMS: resLocals.assessment_instance_remaining_ms,
                serverTimeLimitMS: resLocals.assessment_instance_time_limit_ms,
                serverUpdateURL: `/pl/course_instance/${resLocals.course_instance.id}/assessment_instance/${resLocals.assessment_instance.id}/time_remaining`,
                canTriggerFinish: false,
                showsTimeoutWarning: true,
                reloadOnFail: false,
                csrfToken: resLocals.__csrf_token,
              },
              'time-limit-data',
            )}`
          : ''
      }
    `,
    preContent: html`
      ${RebootModal({ __csrf_token })} ${ResetModal({ __csrf_token })}
      <nav class="navbar navbar-dark navbar-expand-lg ws-topbar" dir="rtl">
        <div class="container-fluid px-1 gap-2">
          <!-- Brand & Question Title -->
          <div class="d-flex align-items-center gap-2">
            <span class="ws-brand-icon" aria-hidden="true">
              <i class="fas fa-code"></i>
            </span>
            <div class="ws-title-group">
              <h1 class="ws-title">
                <a href="${navTitleHref}" target="pl-question-tab" class="ws-title-link" dir="auto">
                  ${navTitle}
                </a>
              </h1>
              <span class="ws-subtitle">ادیتور پایتون</span>
            </div>
          </div>

          <!-- Live Workspace Status Pill -->
          <div class="d-flex align-items-center gap-2 me-2" role="status" aria-live="polite">
            <span id="ws-status-pill" class="ws-status-pill ws-state-launching">
              <span class="ws-status-dot" aria-hidden="true"></span>
              <span id="state" class="badge-workspace">آماده‌سازی...</span>
            </span>
            <span id="message" class="ws-msg-pill"></span>
          </div>

          <!-- Target file & Save Tip (Visible across laptop & desktop widths) -->
          <div class="d-none d-md-flex align-items-center gap-2 mx-auto">
            ${
              primaryExpectedFile
                ? html`<div class="ws-target-file-pill" title="کد نهایی را در این فایل بنویسید و ذخیره کنید">
                    <i class="fas fa-file-code text-warning" aria-hidden="true"></i>
                    <span>فایل جواب:</span>
                    <code dir="ltr">${primaryExpectedFile}</code>
                  </div>`
                : ''
            }
            <div class="ws-save-tip">
              <i class="fas fa-circle-info text-info" aria-hidden="true"></i>
              <span>
                ذخیره با <kbd id="ws-save-kbd" dir="ltr">Ctrl+S</kbd>
                <span class="d-none d-xl-inline">— بعد در صفحه سوال ارسال بزنید</span>
              </span>
            </div>
            <span id="ws-last-saved-badge" class="ws-saved-pill d-none"></span>
          </div>

          <button
            class="navbar-toggler border-secondary py-1 px-2"
            type="button"
            data-bs-toggle="collapse"
            data-bs-target="#workspace-nav"
            aria-label="منوی ابزارها"
          >
            <span class="navbar-toggler-icon"></span>
          </button>

          <div class="collapse navbar-collapse flex-grow-0" id="workspace-nav">
            <ul class="navbar-nav align-items-lg-center gap-2 mt-2 mt-lg-0">
              ${
                resLocals.assessment?.type === 'Exam' && resLocals.assessment_instance_remaining_ms
                  ? html` <li class="nav-item">
                      <div id="countdownProgress"></div>
                      <div class="text-warning small fw-semibold">
                        زمان باقی‌مانده: <span id="countdownDisplay"></span>
                      </div>
                    </li>`
                  : ''
              }
              <li class="nav-item">
                <a href="${navTitleHref}" target="pl-question-tab" class="ws-btn ws-btn-primary">
                  <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>
                  <span>صفحه سوال</span>
                </a>
              </li>
              ${
                gradeSubmit
                  ? html`
                      <li class="nav-item">
                        <button
                          type="button"
                          id="ws-direct-submit-btn"
                          class="ws-btn ws-btn-success"
                          title="ذخیره کد و ارسال مستقیم برای تصحیح"
                        >
                          <i class="fas fa-paper-plane" aria-hidden="true"></i>
                          <span>ذخیره و ارسال</span>
                        </button>
                        <form
                          id="ws-direct-submit-form"
                          method="POST"
                          action="${gradeSubmit.actionUrl}"
                          target="pl-question-tab"
                          class="d-none"
                        >
                          <input type="hidden" name="__csrf_token" value="${gradeSubmit.csrfToken}" />
                          <input type="hidden" name="__variant_id" value="${gradeSubmit.variantId}" />
                          <input type="hidden" name="__action" value="grade" />
                        </form>
                      </li>
                    `
                  : ''
              }
              <li class="nav-item">
                <button type="button" id="ws-fullscreen-btn" class="ws-btn">
                  <i class="fas fa-expand" aria-hidden="true"></i>
                  <span>تمام‌صفحه</span>
                </button>
              </li>
              <li class="nav-item">
                <button
                  id="reboot"
                  type="button"
                  class="ws-btn"
                  data-bs-toggle="modal"
                  data-bs-target="#rebootModal"
                >
                  <i class="fas fa-rotate text-info" aria-hidden="true"></i>
                  <span>راه‌اندازی مجدد</span>
                </button>
              </li>
              <li class="nav-item">
                <button
                  id="reset"
                  type="button"
                  class="ws-btn ws-btn-danger"
                  data-bs-toggle="modal"
                  data-bs-target="#resetModal"
                >
                  <i class="fas fa-trash-can" aria-hidden="true"></i>
                  <span>بازنشانی</span>
                </button>
              </li>
              ${
                showLogs
                  ? html`
                      <li class="nav-item">
                        <a
                          class="ws-btn"
                          href="${urlPrefix}/workspace/${workspace_id}/logs"
                          target="_blank"
                        >
                          <i class="fas fa-terminal text-secondary" aria-hidden="true"></i>
                          <span>گزارش‌ها</span>
                        </a>
                      </li>
                    `
                  : null
              }
              <li class="nav-item">
                <button
                  type="button"
                  class="ws-btn ws-btn-icon"
                  data-bs-toggle="popover"
                  data-bs-container="body"
                  data-bs-placement="bottom"
                  data-bs-html="true"
                  data-bs-content="${escapeHtml(HelpButtonContents(primaryExpectedFile))}"
                  aria-label="راهنمای محیط کاری ابری"
                >
                  <i class="fas fa-circle-question text-info" aria-hidden="true"></i>
                </button>
              </li>
            </ul>
          </div>
        </div>
      </nav>
      <div id="ws-reconnect-banner" class="ws-reconnect-banner d-none" dir="rtl" role="status">
        <div class="d-flex align-items-center gap-2">
          <i class="fas fa-wifi" aria-hidden="true"></i>
          <span>اتصال به سرور قطع شد؛ در حال وصل شدن دوباره...</span>
        </div>
        <button type="button" id="ws-reconnect-reload" class="ws-integrity-dismiss">
          بارگذاری مجدد صفحه
        </button>
      </div>
      <div id="ws-wrong-file-banner" class="ws-wrong-file-banner d-none" dir="rtl" role="alert">
        <div class="d-flex align-items-center gap-2">
          <i class="fas fa-triangle-exclamation text-warning" aria-hidden="true"></i>
          <span id="ws-wrong-file-text"></span>
        </div>
        <button
          type="button"
          id="ws-wrong-file-dismiss"
          class="ws-integrity-dismiss"
          aria-label="بستن هشدار"
        >
          متوجه شدم
        </button>
      </div>
      ${
        showStudentIntegrityNotice
          ? html`
              <div
                id="ws-integrity-banner"
                class="ws-integrity-banner d-none"
                dir="rtl"
                role="note"
              >
                <div class="d-flex align-items-center gap-2">
                  <i class="fas fa-shield-halved text-info" aria-hidden="true"></i>
                  <span>${getIntegrityBannerText(integrityPreset)}</span>
                </div>
                <button type="button" id="ws-integrity-banner-dismiss" class="ws-integrity-dismiss">
                  متوجه شدم
                </button>
              </div>
              <div
                id="ws-paste-nudge"
                class="ws-paste-nudge d-none"
                dir="rtl"
                role="status"
                aria-live="polite"
              >
                <div class="d-flex align-items-start gap-2">
                  <i class="fas fa-circle-info text-warning mt-1" aria-hidden="true"></i>
                  <div class="flex-grow-1">
                    <div id="ws-paste-nudge-text" class="small"></div>
                  </div>
                  <button
                    type="button"
                    id="ws-paste-nudge-close"
                    class="ws-paste-nudge-close"
                    aria-label="بستن"
                  >
                    &times;
                  </button>
                </div>
              </div>
            `
          : ''
      }
    `,
    content: html`
      <div
        id="ws-browser-blocked"
        class="d-none h-100 flex-grow flex-column justify-content-center align-items-center ws-state-screen p-3"
        dir="rtl"
      >
        <div class="ws-state-card text-end">
          <div class="text-center mb-3">
            <i class="fas fa-shield-halved fa-3x text-warning" aria-hidden="true"></i>
          </div>
          <h2 class="h5 fw-bold text-white mb-2 text-center">
            حالت Lockdown سافاری اجازه باز شدن ادیتور را نمی‌دهد
          </h2>
          <p class="small text-secondary mb-3">
            این حالت در سافاری دسترسی‌های مورد نیاز ادیتور (مثل <code>FileReader</code> و
            WebSocket) را می‌بندد. برای ادامه یکی از این دو کار را انجام دهید:
          </p>
          <ol class="small text-light pe-3 mb-3">
            <li class="mb-2">
              <strong>غیرفعال کردن Lockdown فقط برای این سایت:</strong> از منوی
              <code>Safari → Settings for homework.atomathix.ir</code> تیک
              <strong>Enable Lockdown Mode</strong> را بردارید و صفحه را رفرش کنید.
            </li>
            <li>
              <strong>استفاده از Chrome یا Firefox:</strong> ادیتور در این مرورگرها بدون محدودیت باز
              می‌شود.
            </li>
          </ol>
          <div class="d-flex justify-content-center gap-2">
            <button type="button" class="btn btn-primary btn-sm" onclick="location.reload()">
              <i class="fas fa-rotate me-1" aria-hidden="true"></i>
              بررسی مجدد و بارگذاری
            </button>
          </div>
        </div>
      </div>
      <div
        id="loading"
        class="d-flex h-100 flex-grow justify-content-center align-items-center ws-state-screen p-3"
        dir="rtl"
      >
        <div class="ws-state-card text-center">
          <div class="ws-spinner-ring" aria-hidden="true"></div>
          <h2 class="h5 fw-bold text-white mb-2">در حال آماده‌سازی محیط VS Code ابری...</h2>
          <p class="small text-secondary mb-0">
            لطفاً چند ثانیه صبر کنید؛ فایل‌های تمرین شما به‌صورت خودکار بارگذاری می‌شوند.
          </p>
        </div>
      </div>
      <div
        id="stopped"
        class="d-none h-100 flex-grow flex-column justify-content-center align-items-center ws-state-screen p-3 text-center"
        dir="rtl"
      >
        <div class="ws-state-card">
          <i class="fas fa-moon fa-3x text-warning mb-3" aria-hidden="true"></i>
          <h2 class="h5 fw-bold text-white mb-2">محیط کاری ابری به دلیل عدم فعالیت متوقف شد</h2>
          <p class="small text-secondary mb-3">
            فایل‌ها و تغییرات شما به‌صورت خودکار ذخیره شده‌اند. برای ادامه کدنویسی، روی دکمه زیر کلیک
            کنید.
          </p>
          <button id="reload" class="btn btn-primary px-4">
            <i class="fas fa-play me-1" aria-hidden="true"></i>
            راه‌اندازی مجدد محیط کاری
          </button>
        </div>
      </div>
      <div
        id="failed"
        class="d-none h-100 flex-grow flex-column justify-content-center align-items-center ws-state-screen p-3 text-center"
        dir="rtl"
      >
        <div class="ws-state-card">
          <i class="fas fa-circle-exclamation fa-3x text-danger mb-3" aria-hidden="true"></i>
          <h2 class="h5 fw-bold text-white mb-2">بارگذاری محیط کاری ابری ناموفق بود</h2>
          <!-- The client reveals this frame, then writes the failure detail here,
               so role="alert" announces it. -->
          <p id="failed-message" class="small text-danger-emphasis mb-3" role="alert"></p>
          <div class="d-flex justify-content-center gap-2 flex-wrap">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-bs-toggle="modal"
              data-bs-target="#rebootModal"
            >
              <i class="fas fa-rotate me-1" aria-hidden="true"></i>
              راه‌اندازی مجدد محیط کاری
            </button>
            <button type="button" class="btn btn-outline-light btn-sm" onclick="location.reload()">
              تلاش مجدد صفحه
            </button>
          </div>
        </div>
      </div>
      <iframe
        id="workspace"
        class="d-none flex-grow h-100 w-100 border-0"
        title="محیط کاری ابری VS Code"
      ></iframe>
    `,
  });
}

function ResetModal({ __csrf_token }: { __csrf_token: string }) {
  return Modal({
    id: 'resetModal',
    title: 'بازنشانی محیط کاری ابری',
    body: html`
      <div dir="rtl" class="text-end">
        <p class="fw-semibold">آیا از بازنشانی کامل محیط کاری مطمئن هستید؟</p>
        <ul class="fa-ul me-4 ms-0">
          <li class="mb-2">
            <span class="fa-li">
              <i class="fas fa-exclamation-triangle text-danger" aria-hidden="true"></i>
            </span>
            <strong class="text-danger">تمامی تغییرات فایل‌های شما پاک خواهد شد!</strong> محیط کاری
            به فایل‌های اولیه تمرین برمی‌گردد.
          </li>
          <li>
            <span class="fa-li"
              ><i class="fas fa-window-restore text-primary" aria-hidden="true"></i
            ></span>
            بازنشانی در همین زبانه انجام می‌شود.
          </li>
        </ul>
      </div>
    `,
    footer: html`
      <input type="hidden" name="__csrf_token" value="${__csrf_token}" />
      <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">انصراف</button>
      <button name="__action" value="reset" class="btn btn-danger">
        <i class="fas fa-trash-can me-1" aria-hidden="true"></i>
        تایید و بازنشانی
      </button>
    `,
  });
}

function RebootModal({ __csrf_token }: { __csrf_token: string }) {
  return Modal({
    id: 'rebootModal',
    title: 'راه‌اندازی مجدد محیط کاری ابری',
    body: html`
      <div dir="rtl" class="text-end">
        <p class="fw-semibold">آیا از راه‌اندازی مجدد محیط کاری مطمئن هستید؟</p>
        <ul class="fa-ul me-4 ms-0">
          <li class="mb-2">
            <span class="fa-li"
              ><i class="fas fa-shield-halved text-success" aria-hidden="true"></i
            ></span>
            فایل‌ها و کدهای ذخیره‌شده شما <strong>کاملاً محفوظ</strong> باقی می‌مانند.
          </li>
          <li>
            <span class="fa-li"
              ><i class="fas fa-window-restore text-primary" aria-hidden="true"></i
            ></span>
            محیط کاری ابری در همین زبانه مجدداً راه‌اندازی می‌شود.
          </li>
        </ul>
      </div>
    `,
    footer: html`
      <input type="hidden" name="__csrf_token" value="${__csrf_token}" />
      <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">انصراف</button>
      <button name="__action" value="reboot" class="btn btn-primary">
        <i class="fas fa-rotate me-1" aria-hidden="true"></i>
        راه‌اندازی مجدد
      </button>
    `,
  });
}

function HelpButtonContents(primaryExpectedFile: string) {
  const fileTip = primaryExpectedFile
    ? html`فایل <code>${primaryExpectedFile}</code>`
    : html`فایل اصلی سوال`;
  return html`
    <ul class="list-group list-group-flush small" dir="rtl">
      <li class="list-group-item p-2">
        <div class="fw-bold mb-1">۱. ذخیره و ارسال برای داوری</div>
        <div class="text-secondary">
          کد خود را دقیقاً داخل ${fileTip} بنویسید (ذخیره خودکار فعال است یا با
          <code>Ctrl+S</code> / <code>Cmd+S</code> ذخیره کنید)، سپس به تب صفحه سوال برگردید و دکمه
          <span class="badge text-bg-primary">ارسال و تصحیح خودکار</span> را بزنید.
        </div>
      </li>
      <li class="list-group-item p-2">
        <div class="fw-bold mb-1">۲. راه‌اندازی مجدد</div>
        <div class="text-secondary">
          اگر محیط کند شد یا خطای پروکسی دیدید، دکمه <strong>راه‌اندازی مجدد</strong> را بزنید؛
          فایل‌های ذخیره‌شده شما پاک نمی‌شوند.
        </div>
      </li>
      <li class="list-group-item p-2">
        <div class="fw-bold mb-1">۳. بازنشانی (Reset)</div>
        <div class="text-secondary">
          فایل‌ها را به نسخه اولیه تمرین برمی‌گرداند و
          <strong>تمامی تغییرات شما را حذف می‌کند</strong>.
        </div>
      </li>
      <li class="list-group-item p-2">
        <div class="fw-bold mb-1">۴. حفظ اصالت و حریم خصوصی</div>
        <div class="text-secondary">
          تنها تاریخچه ذخیره‌سازی کد و آمار کلی ویرایش (تعداد کاراکترها، بدون ذخیره متن کلیپ‌بورد)
          برای تحلیل آموزشی و تأیید اصالت ثبت می‌شود.
        </div>
      </li>
    </ul>
  `;
}
