import { Router } from 'express';
import asyncHandler from 'express-async-handler';
import { z } from 'zod';

import { HttpStatusError } from '@prairielearn/error';
import { flash } from '@prairielearn/flash';
import { formatDate } from '@prairielearn/formatter';
import { html } from '@prairielearn/html';
import { Hydrate } from '@prairielearn/react/server';
import { IdSchema } from '@prairielearn/zod';

import { PageLayout } from '../../components/PageLayout.js';
import {
  addQuestionReference,
  awardCleanCodeKudos,
  buildIntegrityCsv,
  decodeWatermarkUsers,
  deleteQuestionReference,
  generateOralDefenseForSubmission,
  getIntegrityRunStatus,
  loadAssessmentIntegrityDashboard,
  loadClusterTimelineData,
  loadPairDiffData,
  loadSubmissionReferenceDiff,
  loadWorkspaceReplayData,
  removeWhitelistedIntegrityPair,
  saveAssessmentIntegritySettings,
  setAssessmentBaselineFlag,
  setStudentExperienceFlag,
  startAssessmentIntegrityAnalysis,
  updateSimilarityPairReview,
  updateStudentSignalReview,
  whitelistIntegrityPair,
} from '../../lib/assessment-integrity.js';
import { extractPageContext } from '../../lib/client/page-context.js';

import { InstructorAssessmentIntegrity } from './InstructorAssessmentIntegrity.html.js';

const router = Router();

const ReviewPairBodySchema = z.object({
  __action: z.literal('review_pair'),
  pair_id: IdSchema,
  review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
  reviewer_notes: z.string().max(2000).optional(),
});

const ReviewSignalBodySchema = z.object({
  __action: z.literal('review_signal'),
  signal_id: IdSchema,
  review_status: z.enum(['unreviewed', 'oral_invited', 'suspicious', 'confirmed', 'cleared']),
  reviewer_notes: z.string().max(2000).optional(),
});

const SaveSettingsBodySchema = z.object({
  __action: z.literal('save_assessment_integrity_settings'),
  is_baseline: z.boolean(),
  scoring_preset: z.enum([
    'standard_homework',
    'local_ide_allowed',
    'week1_short_code',
    'ai_assisted_allowed',
  ]),
  allowed_constructs: z.array(z.string().max(64)).max(30).default([]),
  disallowed_constructs: z.array(z.string().max(64)).max(30).default([]),
});

const SaveQuestionRefBodySchema = z.object({
  __action: z.literal('save_question_reference'),
  question_id: IdSchema,
  kind: z.enum(['solution', 'ai_canary']),
  label: z.string().trim().min(1).max(120),
  code_text: z.string().trim().min(1).max(65_536),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });

    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied (must be a student data viewer)');
    }

    const { assessment, __csrf_token: csrfToken } = pageContext;
    const dashboard = await loadAssessmentIntegrityDashboard(assessment.id);

    res.send(
      PageLayout({
        resLocals: res.locals,
        pageTitle: 'یکپارچگی و تحلیل تکلیف',
        navContext: {
          type: 'instructor',
          page: 'assessment',
          subPage: 'integrity',
        },
        options: {
          fullWidth: true,
        },
        content: (
          <Hydrate>
            <InstructorAssessmentIntegrity
              assessmentId={assessment.id}
              assessmentTitle={assessment.title ?? assessment.tid ?? ''}
              baseUrl={`${pageContext.urlPrefix}/assessment/${assessment.id}/integrity`}
              csrfToken={csrfToken}
              canEdit={pageContext.authz_data.has_course_instance_permission_edit}
              isBaseline={dashboard.isBaseline}
              scoringPreset={dashboard.scoringPreset}
              allowedConstructs={dashboard.allowedConstructs}
              disallowedConstructs={dashboard.disallowedConstructs}
              baselineStatus={dashboard.baselineStatus}
              latestRun={
                dashboard.latestRun
                  ? {
                      id: dashboard.latestRun.id,
                      threshold_pct: dashboard.latestRun.threshold_pct,
                      summary_json: dashboard.latestRun.summary_json,
                      created_at: dashboard.latestRun.created_at.toISOString(),
                      completed_at: dashboard.latestRun.completed_at
                        ? dashboard.latestRun.completed_at.toISOString()
                        : null,
                    }
                  : null
              }
              activeRun={dashboard.activeRun}
              studentSignals={dashboard.studentSignals}
              similarityPairs={dashboard.similarityPairs}
              patientZeroByCluster={dashboard.patientZeroByCluster}
              canaryFreeAiClusters={dashboard.canaryFreeAiClusters}
              questionOptions={dashboard.questionOptions}
              questionReferences={dashboard.questionReferences}
              errorHeatmap={dashboard.errorHeatmap}
              testCaseBreakdown={dashboard.testCaseBreakdown}
              strugglingStudents={dashboard.strugglingStudents}
              repeatPairs={dashboard.repeatPairs}
              hourTimeline={dashboard.hourTimeline}
              whitelistedPairs={dashboard.whitelistedPairs}
            />
          </Hydrate>
        ),
      }),
    );
  }),
);

router.get(
  '/run/:run_id(\\d+)/status.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const status = await getIntegrityRunStatus(req.params.run_id, pageContext.assessment.id);
    if (!status) throw new HttpStatusError(404, 'Run not found');
    res.json(status);
  }),
);

router.get(
  '/pair/:pair_id(\\d+).json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }

    const data = await loadPairDiffData(req.params.pair_id, pageContext.assessment.id);
    if (!data) {
      throw new HttpStatusError(404, 'Pair not found');
    }
    res.json(data);
  }),
);

router.get(
  '/workspace/:workspace_id(\\d+)/replay.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }

    const data = await loadWorkspaceReplayData(req.params.workspace_id, pageContext.assessment.id);
    if (!data) {
      throw new HttpStatusError(404, 'Workspace not found in this assessment');
    }
    res.json(data);
  }),
);

router.get(
  '/submission/:submission_id(\\d+)/oral_questions.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const data = await generateOralDefenseForSubmission(
      req.params.submission_id,
      pageContext.assessment.id,
      pageContext.course.path,
    );
    if (!data) throw new HttpStatusError(404, 'Submission not found');
    res.json(data);
  }),
);

router.get(
  '/pair/:pair_id(\\d+)/report',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const data = await loadPairDiffData(req.params.pair_id, pageContext.assessment.id);
    if (!data) throw new HttpStatusError(404, 'Pair not found');

    const tz =
      pageContext.course_instance.display_timezone || pageContext.course.display_timezone || 'UTC';
    const renderLines = (code: string, matched: number[]) => {
      const mSet = new Set(matched);
      return code.split(/\r\n|\r|\n/).map((ln, i) => {
        const bg = mSet.has(i + 1) ? 'background:#fff3cd;' : '';
        return html`<div style="${bg}padding:0 4px;">
          <span style="color:#6c757d;display:inline-block;width:28px;">${i + 1}</span>${ln || ' '}
        </div>`;
      });
    };

    const htmlReport = html`<!doctype html>
      <html lang="fa" dir="rtl">
        <head>
          <meta charset="utf-8" />
          <title>پرونده مستند تشابه کد — ${data.qid}</title>
          <style>
            body {
              font-family: Tahoma, sans-serif;
              margin: 24px;
              color: #212529;
            }
            .meta {
              background: #f8f9fa;
              border: 1px solid #dee2e6;
              padding: 12px;
              border-radius: 8px;
              margin-bottom: 16px;
            }
            .disclaimer {
              background: #fff8e1;
              border: 1px solid #ffe082;
              padding: 8px 12px;
              border-radius: 6px;
              font-size: 12px;
              margin-bottom: 16px;
            }
            .grid {
              display: grid;
              grid-template-columns: 1fr 1fr;
              gap: 16px;
            }
            pre {
              direction: ltr;
              text-align: left;
              font-family: monospace;
              font-size: 12px;
              border: 1px solid #ced4da;
              padding: 8px;
              border-radius: 6px;
              white-space: pre-wrap;
            }
            @media print {
              .no-print {
                display: none;
              }
            }
          </style>
        </head>
        <body>
          <div class="no-print" style="margin-bottom:12px;">
            <button onclick="window.print()">چاپ / ذخیره PDF</button>
          </div>
          <h2>گزارش مستند تشابه‌سنجی AST — ${data.qid}</h2>
          <div class="disclaimer">
            توجه آموزشی: شاخص‌های خودکار تشابه و سبک کدنویسی به تنهایی سند قطعی تقلب نیستند و باید در
            کنار تاریخچه نگارش و گفت‌وگوی شفاهی بررسی شوند.
          </div>
          <div class="meta">
            <div>
              <strong>تشابه AST:</strong> ${data.ast_similarity}% |
              <strong>Containment:</strong> ${data.containment}% |
              <strong>اثرانگشت مشترک:</strong> ${data.shared_fp_count} |
              <strong>وضعیت بررسی:</strong> ${data.review_status}
            </div>
            <div><strong>یادداشت کادر آموزشی:</strong> ${data.reviewer_notes || '—'}</div>
          </div>
          <div class="grid">
            <div>
              <h4>${data.name_a ?? data.uid_a} (${data.uid_a})</h4>
              <div style="font-size:12px;color:#6c757d;margin-bottom:6px;">
                ${data.file_name_a} — ${formatDate(new Date(data.submitted_at_a), tz)}
              </div>
              <pre>${renderLines(data.code_a, data.matched_lines.a)}</pre>
            </div>
            <div>
              <h4>${data.name_b ?? data.uid_b} (${data.uid_b})</h4>
              <div style="font-size:12px;color:#6c757d;margin-bottom:6px;">
                ${data.file_name_b} — ${formatDate(new Date(data.submitted_at_b), tz)}
              </div>
              <pre>${renderLines(data.code_b, data.matched_lines.b)}</pre>
            </div>
          </div>
        </body>
      </html>`.toString();
    res.type('html').send(htmlReport);
  }),
);

router.get(
  '/submission/:submission_id(\\d+)/reference_diff.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const data = await loadSubmissionReferenceDiff(
      req.params.submission_id,
      pageContext.assessment.id,
      pageContext.course.path,
    );
    if (!data) throw new HttpStatusError(404, 'Submission not found');
    res.json(data);
  }),
);

router.get(
  '/cluster/:question_id(\\d+)/:cluster_id(\\d+)/timeline.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const clusterId = Number.parseInt(req.params.cluster_id, 10);
    const data = await loadClusterTimelineData(
      pageContext.assessment.id,
      req.params.question_id,
      clusterId,
    );
    if (!data) throw new HttpStatusError(404, 'Cluster not found');
    res.json(data);
  }),
);

router.get(
  '/cluster/:question_id(\\d+)/:cluster_id(\\d+)/report',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const clusterId = Number.parseInt(req.params.cluster_id, 10);
    const data = await loadClusterTimelineData(
      pageContext.assessment.id,
      req.params.question_id,
      clusterId,
    );
    if (!data) throw new HttpStatusError(404, 'Cluster not found');

    const tz =
      pageContext.course_instance.display_timezone || pageContext.course.display_timezone || 'UTC';

    const htmlReport = html`<!doctype html>
      <html lang="fa" dir="rtl">
        <head>
          <meta charset="utf-8" />
          <title>پرونده مستند خوشه ${data.cluster_id} — ${data.qid}</title>
          <style>
            body {
              font-family: Tahoma, sans-serif;
              margin: 24px;
              color: #212529;
            }
            .disclaimer {
              background: #fff8e1;
              border: 1px solid #ffe082;
              padding: 8px 12px;
              border-radius: 6px;
              font-size: 12px;
              margin-bottom: 16px;
            }
            table {
              width: 100%;
              border-collapse: collapse;
              margin-bottom: 20px;
              font-size: 13px;
            }
            th,
            td {
              border: 1px solid #dee2e6;
              padding: 6px 8px;
              text-align: right;
            }
            th {
              background: #f8f9fa;
            }
            @media print {
              .no-print {
                display: none;
              }
            }
          </style>
        </head>
        <body>
          <div class="no-print" style="margin-bottom:12px;">
            <button onclick="window.print()">چاپ / ذخیره PDF</button>
          </div>
          <h2>پرونده مستند خوشه ${data.cluster_id} — سوال ${data.qid}</h2>
          <div class="disclaimer">
            توجه آموزشی: شاخص‌های خودکار تشابه و تله‌متری برای اولویت‌بندی بررسی هستند و پیش از تصمیم
            نهایی باید با دفاع شفاهی و تاریخچه نگارش ارزیابی شوند.
          </div>
          <h3>اعضای خوشه به ترتیب زمان ارسال</h3>
          <table>
            <thead>
              <tr>
                <th>دانشجو</th>
                <th>شناسه</th>
                <th>زمان ارسال</th>
                <th>تعداد اسنپ‌شات</th>
                <th>رویدادهای Paste</th>
              </tr>
            </thead>
            <tbody>
              ${data.members.map(
                (m) => html`
                  <tr>
                    <td>${m.name ?? m.uid}</td>
                    <td>${m.uid}</td>
                    <td>${formatDate(new Date(m.submitted_at), tz)}</td>
                    <td>${m.snapshots.length}</td>
                    <td>
                      ${
                        m.paste_events.length > 0
                          ? m.paste_events.map((pe) => `${pe.pasted_chars} کاراکتر`).join('، ')
                          : '۰'
                      }
                    </td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
          <h3>جفت‌های مشابه داخل خوشه</h3>
          <table>
            <thead>
              <tr>
                <th>دانشجوی اول</th>
                <th>دانشجوی دوم</th>
                <th>تشابه AST</th>
                <th>Containment</th>
                <th>فاصله ارسال</th>
                <th>وضعیت بررسی</th>
                <th>یادداشت</th>
              </tr>
            </thead>
            <tbody>
              ${data.pairs.map(
                (p) => html`
                  <tr>
                    <td>${p.name_a ?? p.uid_a} (${p.uid_a})</td>
                    <td>${p.name_b ?? p.uid_b} (${p.uid_b})</td>
                    <td>${p.ast_similarity}%</td>
                    <td>${p.containment}%</td>
                    <td>${p.time_gap_seconds != null ? `${p.time_gap_seconds} ثانیه` : '—'}</td>
                    <td>${p.review_status}</td>
                    <td>${p.reviewer_notes || '—'}</td>
                  </tr>
                `,
              )}
            </tbody>
          </table>
        </body>
      </html>`.toString();

    res.type('html').send(htmlReport);
  }),
);

router.get(
  '/export.csv',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }
    const type = req.query.type === 'pairs' ? 'pairs' : 'signals';
    const csv = await buildIntegrityCsv(pageContext.assessment.id, type);
    const safeTid = (pageContext.assessment.tid ?? pageContext.assessment.id).replaceAll(
      /[^a-zA-Z0-9_-]/g,
      '_',
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="integrity_${safeTid}_${type}.csv"`);
    res.send(csv);
  }),
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'assessment',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied');
    }

    if (req.body.__action === 'run_analysis') {
      const rawThreshold = Number.parseFloat(String(req.body.threshold_pct ?? '75'));
      const thresholdPct = Number.isFinite(rawThreshold)
        ? Math.min(98, Math.max(40, rawThreshold))
        : 75;
      const rawMaxDf = Number.parseFloat(String(req.body.max_df_pct ?? '45'));
      const maxDfRatio = Number.isFinite(rawMaxDf)
        ? Math.min(100, Math.max(25, rawMaxDf)) / 100
        : 0.45;

      const { runId, alreadyRunning } = await startAssessmentIntegrityAnalysis({
        assessmentId: pageContext.assessment.id,
        authnUserId: pageContext.authz_data.authn_user.id,
        coursePath: pageContext.course.path,
        thresholdPct,
        maxDfRatio,
      });

      if (req.headers.accept?.includes('application/json')) {
        res.json({ ok: true, run_id: runId, already_running: alreadyRunning });
        return;
      }

      flash(
        'notice',
        alreadyRunning
          ? 'یک تحلیل از قبل در حال اجرا است؛ لطفاً چند ثانیه صبر کنید.'
          : 'تحلیل یکپارچگی در پس‌زمینه آغاز شد؛ صفحه به‌صورت خودکار به‌روزرسانی می‌شود.',
      );
      res.redirect(req.originalUrl);
      return;
    }

    if (req.body.__action === 'review_pair') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied (must be a student data editor)');
      }
      const parsed = ReviewPairBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpStatusError(400, 'Invalid review payload');
      }

      await updateSimilarityPairReview({
        pairId: parsed.data.pair_id,
        assessmentId: pageContext.assessment.id,
        reviewStatus: parsed.data.review_status,
        reviewerNotes: parsed.data.reviewer_notes?.trim() || null,
        reviewerUserId: pageContext.authz_data.authn_user.id,
      });

      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'review_signal') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied (must be a student data editor)');
      }
      const parsed = ReviewSignalBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpStatusError(400, 'Invalid signal review payload');
      }

      await updateStudentSignalReview({
        signalId: parsed.data.signal_id,
        assessmentId: pageContext.assessment.id,
        reviewStatus: parsed.data.review_status,
        reviewerNotes: parsed.data.reviewer_notes?.trim() || null,
        reviewerUserId: pageContext.authz_data.authn_user.id,
      });

      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'save_assessment_integrity_settings') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const parsed = SaveSettingsBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpStatusError(400, 'Invalid integrity settings payload');
      }
      await saveAssessmentIntegritySettings({
        assessmentId: pageContext.assessment.id,
        isBaseline: parsed.data.is_baseline,
        scoringPreset: parsed.data.scoring_preset,
        allowedConstructs: parsed.data.allowed_constructs,
        disallowedConstructs: parsed.data.disallowed_constructs,
        updatedByUserId: pageContext.authz_data.authn_user.id,
      });
      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'save_question_reference') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const parsed = SaveQuestionRefBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new HttpStatusError(400, 'Invalid question reference payload');
      }
      const id = await addQuestionReference({
        courseId: pageContext.course.id,
        questionId: parsed.data.question_id,
        kind: parsed.data.kind,
        label: parsed.data.label,
        codeText: parsed.data.code_text,
        createdByUserId: pageContext.authz_data.authn_user.id,
      });
      res.json({ ok: true, id });
      return;
    }

    if (req.body.__action === 'delete_question_reference') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const referenceId = IdSchema.parse(req.body.reference_id);
      await deleteQuestionReference({
        referenceId,
        courseId: pageContext.course.id,
      });
      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'toggle_student_experience') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const userId = IdSchema.parse(req.body.user_id);
      const priorExp =
        req.body.prior_python_experience === true || req.body.prior_python_experience === 'true';
      const note =
        typeof req.body.note === 'string' && req.body.note.trim()
          ? req.body.note.trim().slice(0, 300)
          : null;
      await setStudentExperienceFlag({
        courseInstanceId: pageContext.course_instance.id,
        userId,
        priorPythonExperience: priorExp,
        note,
        updatedByUserId: pageContext.authz_data.authn_user.id,
      });
      res.json({ ok: true, prior_python_experience: priorExp });
      return;
    }

    if (req.body.__action === 'award_kudos') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const submissionId = IdSchema.parse(req.body.submission_id);
      await awardCleanCodeKudos({
        submissionId,
        assessmentId: pageContext.assessment.id,
        awardedByUserId: pageContext.authz_data.authn_user.id,
        note:
          typeof req.body.note === 'string' ? req.body.note.slice(0, 300) : 'کدنویسی اصیل و تمیز',
      });
      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'decode_watermark') {
      const text = typeof req.body.text === 'string' ? req.body.text : '';
      const users = await decodeWatermarkUsers(text);
      res.json({ users });
      return;
    }

    if (req.body.__action === 'toggle_baseline') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const nextBaseline = req.body.is_baseline === true || req.body.is_baseline === 'true';
      await setAssessmentBaselineFlag({
        assessmentId: pageContext.assessment.id,
        isBaseline: nextBaseline,
        updatedByUserId: pageContext.authz_data.authn_user.id,
      });
      res.json({ ok: true, is_baseline: nextBaseline });
      return;
    }

    if (req.body.__action === 'whitelist_pair') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const userIdA = IdSchema.parse(req.body.user_id_a);
      const userIdB = IdSchema.parse(req.body.user_id_b);
      const reason =
        typeof req.body.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 300)
          : 'همکاری مجاز (تأیید استاد)';
      await whitelistIntegrityPair({
        assessmentId: pageContext.assessment.id,
        userIdA,
        userIdB,
        reason,
        createdByUserId: pageContext.authz_data.authn_user.id,
      });
      res.json({ ok: true });
      return;
    }

    if (req.body.__action === 'remove_whitelist_pair') {
      if (!pageContext.authz_data.has_course_instance_permission_edit) {
        throw new HttpStatusError(403, 'Access denied');
      }
      const userIdA = IdSchema.parse(req.body.user_id_a);
      const userIdB = IdSchema.parse(req.body.user_id_b);
      await removeWhitelistedIntegrityPair({
        assessmentId: pageContext.assessment.id,
        userIdA,
        userIdB,
      });
      res.json({ ok: true });
      return;
    }

    throw new HttpStatusError(400, `Unknown __action: ${String(req.body.__action)}`);
  }),
);

export default router;
