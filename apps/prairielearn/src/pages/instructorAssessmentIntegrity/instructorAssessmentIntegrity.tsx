import { Router } from 'express';
import asyncHandler from 'express-async-handler';
import { z } from 'zod';

import { HttpStatusError } from '@prairielearn/error';
import { flash } from '@prairielearn/flash';
import { html } from '@prairielearn/html';
import { Hydrate } from '@prairielearn/react/server';
import { IdSchema } from '@prairielearn/zod';

import { PageLayout } from '../../components/PageLayout.js';
import {
  awardCleanCodeKudos,
  buildIntegrityCsv,
  decodeWatermarkUsers,
  generateOralDefenseForSubmission,
  loadAssessmentIntegrityDashboard,
  loadClusterTimelineData,
  loadPairDiffData,
  loadSubmissionReferenceDiff,
  loadWorkspaceReplayData,
  removeWhitelistedIntegrityPair,
  runAssessmentIntegrityAnalysis,
  setAssessmentBaselineFlag,
  updateSimilarityPairReview,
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
              latestRun={
                dashboard.latestRun
                  ? {
                      id: dashboard.latestRun.id,
                      threshold_pct: dashboard.latestRun.threshold_pct,
                      summary_json: dashboard.latestRun.summary_json,
                      created_at: dashboard.latestRun.created_at.toISOString(),
                    }
                  : null
              }
              studentSignals={dashboard.studentSignals}
              similarityPairs={dashboard.similarityPairs}
              patientZeroByCluster={dashboard.patientZeroByCluster}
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
          <div class="meta">
            <div>
              <strong>تشابه AST:</strong> ${data.ast_similarity}% |
              <strong>Containment:</strong> ${data.containment}% |
              <strong>وضعیت بررسی:</strong> ${data.review_status}
            </div>
            <div><strong>یادداشت کادر آموزشی:</strong> ${data.reviewer_notes || '—'}</div>
          </div>
          <div class="grid">
            <div>
              <h4>${data.name_a ?? data.uid_a} (${data.uid_a})</h4>
              <div style="font-size:12px;color:#6c757d;margin-bottom:6px;">
                ${data.file_name_a} — ${data.submitted_at_a}
              </div>
              <pre>${renderLines(data.code_a, data.matched_lines.a)}</pre>
            </div>
            <div>
              <h4>${data.name_b ?? data.uid_b} (${data.uid_b})</h4>
              <div style="font-size:12px;color:#6c757d;margin-bottom:6px;">
                ${data.file_name_b} — ${data.submitted_at_b}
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
                    <td>${m.submitted_at}</td>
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

      const { carriedOverReviews, staleReviews } = await runAssessmentIntegrityAnalysis({
        assessmentId: pageContext.assessment.id,
        authnUserId: pageContext.authz_data.authn_user.id,
        coursePath: pageContext.course.path,
        thresholdPct,
        maxDfRatio,
      });

      const carryMsg =
        carriedOverReviews > 0
          ? ` (وضعیت بررسی ${carriedOverReviews} جفت از تحلیل قبلی حفظ شد${staleReviews > 0 ? `؛ ${staleReviews} مورد با ارسال جدیدتر` : ''}.)`
          : '';
      flash(
        'success',
        `تحلیل یکپارچگی، تشابه‌سنجی AST و شاخص‌های ریسک با موفقیت انجام شد.${carryMsg}`,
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
