import { Router } from 'express';
import asyncHandler from 'express-async-handler';

import { HttpStatusError } from '@prairielearn/error';
import { flash } from '@prairielearn/flash';
import { Hydrate } from '@prairielearn/react/server';

import { PageLayout } from '../../components/PageLayout.js';
import { extractPageContext } from '../../lib/client/page-context.js';
import {
  buildAtRiskStudentsCsv,
  buildTermRiskRankingCsv,
  getSnapshotPrunePreview,
  loadCourseInstanceIntegrityOverview,
  pruneHealthyIntermediateSnapshots,
} from '../../lib/course-instance-integrity.js';

import { InstructorInstanceAdminIntegrity } from './InstructorInstanceAdminIntegrity.html.js';

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'courseInstance',
      accessType: 'instructor',
    });

    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied (must be a student data viewer)');
    }

    const { course_instance: courseInstance, urlPrefix, __csrf_token: csrfToken } = pageContext;
    const overview = await loadCourseInstanceIntegrityOverview(courseInstance.id);

    res.send(
      PageLayout({
        resLocals: res.locals,
        pageTitle: 'یکپارچگی و رصد کل ترم',
        navContext: {
          type: 'instructor',
          page: 'instance_admin',
          subPage: 'integrity',
        },
        options: {
          fullWidth: true,
        },
        content: (
          <Hydrate>
            <InstructorInstanceAdminIntegrity
              courseInstanceName={courseInstance.long_name ?? courseInstance.short_name}
              urlPrefix={urlPrefix}
              csrfToken={csrfToken}
              canEdit={pageContext.authz_data.has_course_instance_permission_edit}
              assessments={overview.assessments}
              repeatPairs={overview.repeatPairs}
              chronicallyStruggling={overview.chronicallyStruggling}
              questionHealth={overview.questionHealth}
              cleanCodeLeaders={overview.cleanCodeLeaders}
              signalPrecision={overview.signalPrecision}
              storageStats={overview.storageStats}
              termRiskRanking={overview.termRiskRanking}
              ghostStudents={overview.ghostStudents}
            />
          </Hydrate>
        ),
      }),
    );
  }),
);

router.get(
  '/risk-ranking.csv',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'courseInstance',
      accessType: 'instructor',
    });

    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied (must be a student data viewer)');
    }

    const blindMode = req.query.blind === '1' || req.query.blind === 'true';
    const overview = await loadCourseInstanceIntegrityOverview(pageContext.course_instance.id);
    const csv = buildTermRiskRankingCsv({
      rows: overview.termRiskRanking,
      blindMode,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="term-risk-ranking-${pageContext.course_instance.id}${blindMode ? '-blind' : ''}.csv"`,
    );
    res.send(csv);
  }),
);

router.get(
  '/at-risk.csv',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'courseInstance',
      accessType: 'instructor',
    });

    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied (must be a student data viewer)');
    }

    const blindMode = req.query.blind === '1' || req.query.blind === 'true';
    const overview = await loadCourseInstanceIntegrityOverview(pageContext.course_instance.id);
    const csv = buildAtRiskStudentsCsv({
      chronicallyStruggling: overview.chronicallyStruggling,
      ghostStudents: overview.ghostStudents,
      blindMode,
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="at-risk-students-${pageContext.course_instance.id}${blindMode ? '-blind' : ''}.csv"`,
    );
    res.send(csv);
  }),
);

router.get(
  '/prune_preview.json',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'courseInstance',
      accessType: 'instructor',
    });

    if (!pageContext.authz_data.has_course_instance_permission_view) {
      throw new HttpStatusError(403, 'Access denied (must be a student data viewer)');
    }

    const rawDays = Number.parseInt(String(req.query.retention_days ?? '30'), 10);
    const retentionDays = Number.isFinite(rawDays) ? Math.min(365, Math.max(7, rawDays)) : 30;
    const stats = await getSnapshotPrunePreview(pageContext.course_instance.id, retentionDays);
    res.json(stats);
  }),
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const pageContext = extractPageContext(res.locals, {
      pageType: 'courseInstance',
      accessType: 'instructor',
    });
    if (!pageContext.authz_data.has_course_instance_permission_edit) {
      throw new HttpStatusError(403, 'Access denied (must be a student data editor)');
    }

    if (req.body.__action === 'prune_snapshots') {
      const rawDays = Number.parseInt(String(req.body.retention_days ?? '30'), 10);
      const retentionDays = Number.isFinite(rawDays) ? Math.min(365, Math.max(7, rawDays)) : 30;
      const result = await pruneHealthyIntermediateSnapshots(
        pageContext.course_instance.id,
        retentionDays,
      );
      const freedMb = (result.freedBytes / (1024 * 1024)).toFixed(2);
      flash(
        'success',
        result.deletedCount > 0
          ? `${result.deletedCount} اسنپ‌شات میانی سالم (${freedMb} مگابایت، قدیمی‌تر از ${retentionDays} روز) با حفظ مدارک پرونده‌های مشکوک و تمرین‌های تحلیل‌نشده پاک‌سازی شد.`
          : `اسنپ‌شات میانی قابل پاک‌سازی (قدیمی‌تر از ${retentionDays} روز) یافت نشد.`,
      );
      res.redirect(req.originalUrl);
      return;
    }

    throw new HttpStatusError(400, `Unknown __action: ${String(req.body.__action)}`);
  }),
);

export default router;
