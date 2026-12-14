import { type Response, Router } from 'express';
import asyncHandler from 'express-async-handler';

import * as error from '@prairielearn/error';
import * as sqldb from '@prairielearn/postgres';
import { generateSignedToken } from '@prairielearn/signed-token';
import * as workspaceUtils from '@prairielearn/workspace-utils';

import { config } from '../../lib/config.js';
import {
  captureWorkspaceSnapshotsFromDisk,
  getAssessmentIntegrityPreset,
  getWorkspaceFileStatus,
  recordWorkspaceTelemetryBatch,
} from '../../lib/workspace-integrity.js';
import { selectVariantIdForWorkspace } from '../../models/workspace.js';

import { Workspace } from './workspace.html.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);

async function getNavTitleHref(
  res: Response,
  publicQuestionEndpoint: boolean,
  variantId: string,
): Promise<string> {
  if (publicQuestionEndpoint) {
    return `/pl/public/course/${res.locals.course_id}/question/${res.locals.question_id}/preview?variant_id=${variantId}`;
  } else if (res.locals.assessment == null) {
    // Instructor preview. This could be a preview at either the course or course
    // instance level. Generate a link appropriately.
    if (res.locals.course_instance) {
      return `/pl/course_instance/${res.locals.course_instance.id}/instructor/question/${res.locals.question_id}/preview?variant_id=${variantId}`;
    } else {
      return `/pl/course/${res.locals.course_id}/question/${res.locals.question_id}/preview?variant_id=${variantId}`;
    }
  } else {
    // Student assessment. If it's a homework, we'll include the variant ID in the URL
    // in case this workspace is for a non-current variant.
    const query = res.locals.assessment.type === 'Homework' ? `?variant_id=${variantId}` : '';
    return `/pl/course_instance/${res.locals.course_instance.id}/instance_question/${res.locals.instance_question_id}${query}`;
  }
}

export default function ({ publicQuestionEndpoint }: { publicQuestionEndpoint: boolean }) {
  const router = Router();

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      let navTitle: string, pageTitle: string | undefined, pageNote: string | undefined;

      if (publicQuestionEndpoint || res.locals.assessment == null) {
        // public or instructor preview
        pageTitle = 'پیش‌نمایش محیط کاری ابری';
        pageNote = res.locals.question.qid;
        navTitle = res.locals.question.qid;
      } else {
        // student assessment
        pageTitle = 'محیط کاری ابری';
        navTitle = `${res.locals.instance_question_info.question_number} - ${res.locals.course.short_name}`;
      }

      const variantId = await selectVariantIdForWorkspace(res.locals.workspace_id);
      const navTitleHref = await getNavTitleHref(res, publicQuestionEndpoint, variantId);
      const gradeSubmit =
        !publicQuestionEndpoint &&
        res.locals.assessment != null &&
        res.locals.course_instance?.id &&
        res.locals.instance_question_id
          ? (() => {
              const actionUrl = `/pl/course_instance/${res.locals.course_instance.id}/instance_question/${res.locals.instance_question_id}`;
              return {
                actionUrl,
                csrfToken: generateSignedToken(
                  { url: actionUrl, authn_user_id: res.locals.authn_user?.id },
                  config.secretKey,
                ),
                variantId: String(variantId),
              };
            })()
          : null;
      const integrityPreset =
        !publicQuestionEndpoint && res.locals.assessment?.id
          ? await getAssessmentIntegrityPreset(res.locals.assessment.id)
          : 'standard_homework';
      const expectedFiles: string[] = Array.isArray(res.locals.question?.workspace_graded_files)
        ? res.locals.question.workspace_graded_files.filter(
            (f: unknown): f is string => typeof f === 'string' && f.trim().length > 0,
          )
        : [];
      const courseInstanceId = res.locals.course_instance?.id
        ? String(res.locals.course_instance.id)
        : 'preview';

      res.send(
        Workspace({
          pageTitle,
          pageNote,
          navTitle,
          navTitleHref,
          showLogs:
            res.locals.authz_data?.has_course_instance_permission_view ||
            res.locals.authz_data?.has_course_permission_preview,
          heartbeatIntervalSec: config.workspaceHeartbeatIntervalSec,
          visibilityTimeoutSec: config.workspaceVisibilityTimeoutSec,
          socketToken: generateSignedToken(
            { workspace_id: res.locals.workspace_id.toString() },
            config.secretKey,
          ),
          integrityPreset,
          courseInstanceId,
          expectedFiles,
          gradeSubmit,
          resLocals: res.locals,
        }),
      );
    }),
  );

  router.get(
    '/file_status.json',
    asyncHandler(async (_req, res) => {
      const status = await getWorkspaceFileStatus(String(res.locals.workspace_id));
      res.json(status);
    }),
  );

  router.post(
    '/',
    asyncHandler(async (req, res, next) => {
      const workspace_id = res.locals.workspace_id;

      if (req.body.__action === 'reboot') {
        await captureWorkspaceSnapshotsFromDisk(workspace_id, 'stop', { bypassThrottle: true });
        await workspaceUtils.updateWorkspaceState(
          workspace_id,
          'stopped',
          'در حال راه‌اندازی مجدد کانتینر',
        );
        await sqldb.execute(sql.update_workspace_rebooted_at_now, {
          workspace_id,
        });
        res.redirect(req.originalUrl);
      } else if (req.body.__action === 'reset') {
        await captureWorkspaceSnapshotsFromDisk(workspace_id, 'stop', { bypassThrottle: true });
        await sqldb.runInTransactionAsync(async () => {
          await workspaceUtils.updateWorkspaceState(
            workspace_id,
            'uninitialized',
            'در حال بازنشانی کانتینر',
          );
          await sqldb.execute(sql.increment_workspace_version, { workspace_id });
        });
        res.redirect(req.originalUrl);
      } else if (req.body.__action === 'telemetry') {
        const events = Array.isArray(req.body.events) ? req.body.events : [req.body];
        await recordWorkspaceTelemetryBatch(workspace_id, events);
        res.status(204).end();
      } else {
        return next(new error.HttpStatusError(400, `unknown __action: ${req.body.__action}`));
      }
    }),
  );

  return router;
}
