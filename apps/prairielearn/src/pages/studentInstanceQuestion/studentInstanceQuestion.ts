import assert from 'assert';

import { type Request, type Response, Router } from 'express';
import { z } from 'zod';

import { HttpStatusError } from '@prairielearn/error';
import { loadSqlEquiv, queryOptionalScalar, queryRows } from '@prairielearn/postgres';
import { IdSchema } from '@prairielearn/zod';

import checkPlanGrantsForQuestion from '../../ee/middlewares/checkPlanGrantsForQuestion.js';
import { gradeAssessmentInstance } from '../../lib/assessment.js';
import { getAssessmentSyllabusPolicy } from '../../lib/assessment-integrity.js';
import { canDeleteAssessmentInstance } from '../../lib/assessment.shared.js';
import { getQuestionCopyTargets } from '../../lib/copy-content.js';
import { type File } from '../../lib/db-types.js';
import { features } from '../../lib/features/index.js';
import { deleteFile, uploadFile } from '../../lib/file-store.js';
import { getQuestionGroupPermissions } from '../../lib/groups.js';
import { idsEqual } from '../../lib/id.js';
import {
  matchSyllabusViolations,
  resolveEffectiveDisallowedConstructs,
} from '../../lib/integrity/syllabus-constructs.js';
import { reportIssueFromForm } from '../../lib/issues.js';
import { getAndRenderVariant, renderPanelsForSubmission } from '../../lib/question-render.js';
import { processSubmission } from '../../lib/question-submission.js';
import { typedAsyncHandler } from '../../lib/res-locals.js';
import { getAssessmentQuestionStats } from '../../lib/student-engagement.js';
import {
  getStudentGamificationProfile,
  invalidateStudentGamificationCache,
} from '../../lib/student-gamification.js';
import {
  awardTaKudos,
  getCommunitySpotlightSolutions,
  getInstanceQuestionKudos,
  isAssessmentDeadlinePassed,
  revokeTaKudos,
  setSpotlightOptIn,
} from '../../lib/student-phase3.js';
import {
  getCourseEfficiencyBundle,
  getQuestionEfficiencyComparison,
  getUserQuestionCraftStatus,
} from '../../lib/submission-efficiency.js';
import { getCanonicalHost } from '../../lib/url.js';
import { getAssessmentIntegrityPreset } from '../../lib/workspace-integrity.js';
import clientFingerprint from '../../middlewares/clientFingerprint.js';
import { enterpriseOnly } from '../../middlewares/enterpriseOnly.js';
import { logPageView } from '../../middlewares/logPageView.js';
import { selectEnabledToolsForInstanceQuestion } from '../../models/assessment.js';
import { selectUserById } from '../../models/user.js';
import { selectAndAuthzVariant, selectVariantsByInstanceQuestion } from '../../models/variant.js';

import {
  type QuestionDelightConfig,
  type StepperQuestionItem,
  StudentInstanceQuestion,
} from './studentInstanceQuestion.html.js';

const StepperQuestionRowSchema = z.object({
  instance_question_id: z.string(),
  question_number: z.string(),
  score_perc: z.coerce.number(),
  highest_submission_score: z.coerce.number().nullable(),
  number_attempts: z.coerce.number(),
  question_access_mode: z.enum([
    'default',
    'blocked_sequence',
    'blocked_lockpoint',
    'read_only_lockpoint',
  ]),
});

const sql = loadSqlEquiv(import.meta.url);

const router = Router({ mergeParams: true });

router.use(enterpriseOnly(() => checkPlanGrantsForQuestion));
router.use((req, res, next) => {
  // We deliberately use `url` instead of `originalUrl`. The former is relative to
  // where this router is mounted, while the latter is absolute to the app.
  const { pathname } = new URL(req.url, getCanonicalHost(req));

  // Because this router is mounted a general path, its middleware will also
  // be run for sub-routes like `submissions/:submission_id/file/:filename`
  // and `clientFilesQuestion/:filename`.
  //
  // We only want to run this middleware for requests to the main page itself,
  // as that's the only page that will record log entries with fingerprints. It
  // would be confusing if the fingerprint change count was incremented without
  // a corresponding log entry.
  if (pathname !== '/') {
    next();
    return;
  }

  clientFingerprint(req, res, next);
});

async function processFileUpload(req: Request, res: Response) {
  if (!res.locals.assessment_instance.open) {
    throw new HttpStatusError(403, 'Assessment is not open');
  }
  if (!res.locals.assessment.allow_personal_notes) {
    throw new HttpStatusError(403, 'This assessment does not allow personal notes.');
  }
  if (!res.locals.authz_result.active) {
    throw new HttpStatusError(403, 'This assessment is not accepting submissions at this time.');
  }
  if (!req.file) {
    throw new HttpStatusError(400, 'No file uploaded');
  }

  const variant = await selectAndAuthzVariant({
    unsafe_variant_id: req.body.__variant_id,
    variant_course: res.locals.course,
    question_id: res.locals.question.id,
    course_instance_id: res.locals.course_instance.id,
    instance_question_id: res.locals.instance_question.id,
    authz_data: res.locals.authz_data,
    authn_user: res.locals.authn_user,
    user: res.locals.user,
    is_administrator: res.locals.is_administrator,
  });

  await uploadFile({
    display_filename: req.file.originalname,
    contents: req.file.buffer,
    type: 'student_upload',
    assessment_id: res.locals.assessment.id,
    assessment_instance_id: res.locals.assessment_instance.id,
    instance_question_id: res.locals.instance_question.id,
    user_id: res.locals.user.id,
    authn_user_id: res.locals.authn_user.id,
  });

  return variant.id;
}

async function processTextUpload(req: Request, res: Response) {
  if (!res.locals.assessment_instance.open) {
    throw new HttpStatusError(403, 'Assessment is not open');
  }
  if (!res.locals.assessment.allow_personal_notes) {
    throw new HttpStatusError(403, 'This assessment does not allow personal notes.');
  }
  if (!res.locals.authz_result.active) {
    throw new HttpStatusError(403, 'This assessment is not accepting submissions at this time.');
  }

  const variant = await selectAndAuthzVariant({
    unsafe_variant_id: req.body.__variant_id,
    variant_course: res.locals.course,
    question_id: res.locals.question.id,
    course_instance_id: res.locals.course_instance.id,
    instance_question_id: res.locals.instance_question.id,
    authz_data: res.locals.authz_data,
    authn_user: res.locals.authn_user,
    user: res.locals.user,
    is_administrator: res.locals.is_administrator,
  });

  await uploadFile({
    display_filename: req.body.filename,
    contents: Buffer.from(req.body.contents),
    type: 'student_upload',
    assessment_id: res.locals.assessment.id,
    assessment_instance_id: res.locals.assessment_instance.id,
    instance_question_id: res.locals.instance_question.id,
    user_id: res.locals.user.id,
    authn_user_id: res.locals.authn_user.id,
  });

  return variant.id;
}

async function processDeleteFile(req: Request, res: Response) {
  if (!res.locals.assessment_instance.open) {
    throw new HttpStatusError(403, 'Assessment is not open');
  }
  if (!res.locals.assessment.allow_personal_notes) {
    throw new HttpStatusError(403, 'This assessment does not allow personal notes.');
  }
  if (!res.locals.authz_result.active) {
    throw new HttpStatusError(403, 'This assessment is not accepting submissions at this time.');
  }

  const variant = await selectAndAuthzVariant({
    unsafe_variant_id: req.body.__variant_id,
    variant_course: res.locals.course,
    question_id: res.locals.question.id,
    course_instance_id: res.locals.course_instance.id,
    instance_question_id: res.locals.instance_question.id,
    authz_data: res.locals.authz_data,
    authn_user: res.locals.authn_user,
    user: res.locals.user,
    is_administrator: res.locals.is_administrator,
  });

  // Check the requested file belongs to the current instance question
  const validFiles =
    res.locals.file_list?.filter((file: File) => idsEqual(file.id, req.body.file_id)) ?? [];
  if (validFiles.length === 0) {
    throw new HttpStatusError(404, `No such file_id: ${req.body.file_id}`);
  }
  const file = validFiles[0];

  if (file.type !== 'student_upload') {
    throw new HttpStatusError(403, `Cannot delete file type ${file.type} for file_id=${file.id}`);
  }

  await deleteFile(file.id, res.locals.authn_user.id);

  return variant.id;
}

async function validateAndProcessSubmission(req: Request, res: Response) {
  if (!res.locals.assessment_instance.open) {
    throw new HttpStatusError(400, 'assessment_instance is closed');
  }
  if (!res.locals.instance_question.open) {
    throw new HttpStatusError(400, 'instance_question is closed');
  }
  if (!res.locals.authz_result.active) {
    throw new HttpStatusError(400, 'This assessment is not accepting submissions at this time.');
  }
  if (res.locals.instance_question_info.question_access_mode === 'read_only_lockpoint') {
    throw new HttpStatusError(403, 'This question is read-only after crossing a lockpoint');
  }
  if (res.locals.group_config?.has_roles && !res.locals.group_role_permissions.can_submit) {
    throw new HttpStatusError(
      403,
      'Your current group role does not give you permission to submit to this question.',
    );
  }
  return await processSubmission(req, res, { studentSubmission: true });
}

const AwardKudosBodySchema = z.object({
  submission_id: IdSchema,
  kudos_type: z.enum(['clean_code', 'creative_solution']),
  note: z.string().trim().min(3).max(300),
});

const RevokeKudosBodySchema = z.object({
  kudos_id: IdSchema,
});

const ToggleSpotlightBodySchema = z.object({
  kudos_id: IdSchema,
  opt_in: z.enum(['true', 'false']),
});

router.post(
  '/',
  typedAsyncHandler<'instance-question', { client_fingerprint_id: string }>(async (req, res) => {
    if (req.body.__action === 'award_ta_kudos') {
      const taKudosEnabled =
        res.locals.assessment.type === 'Homework' &&
        (await features.enabledFromLocals('student-ta-kudos', res.locals));
      if (!taKudosEnabled || !res.locals.authz_data.has_course_instance_permission_view) {
        throw new HttpStatusError(403, 'Not authorized to award TA Kudos');
      }
      const parsed = AwardKudosBodySchema.parse(req.body);
      const awarded = await awardTaKudos({
        courseInstanceId: res.locals.course_instance.id,
        instanceQuestionId: res.locals.instance_question.id,
        submissionId: parsed.submission_id,
        awardedByUserId: res.locals.authn_user.id,
        kudosType: parsed.kudos_type,
        note: parsed.note,
      });
      if (!awarded) {
        throw new HttpStatusError(404, 'Submission not found for this instance question');
      }
      res.redirect(req.originalUrl);
      return;
    }

    if (req.body.__action === 'revoke_ta_kudos') {
      const taKudosEnabled =
        res.locals.assessment.type === 'Homework' &&
        (await features.enabledFromLocals('student-ta-kudos', res.locals));
      if (!taKudosEnabled || !res.locals.authz_data.has_course_instance_permission_view) {
        throw new HttpStatusError(403, 'Not authorized to manage TA Kudos');
      }
      const parsed = RevokeKudosBodySchema.parse(req.body);
      await revokeTaKudos({
        courseInstanceId: res.locals.course_instance.id,
        instanceQuestionId: res.locals.instance_question.id,
        kudosId: parsed.kudos_id,
        studentUserId: res.locals.user.id,
      });
      res.redirect(req.originalUrl);
      return;
    }

    if (req.body.__action === 'toggle_spotlight_opt_in') {
      const taKudosEnabled =
        res.locals.assessment.type === 'Homework' &&
        !res.locals.lockdown_browser &&
        (await features.enabledFromLocals('student-ta-kudos', res.locals));
      if (!taKudosEnabled || !idsEqual(res.locals.user.id, res.locals.authn_user.id)) {
        throw new HttpStatusError(403, 'Not authorized to update Community Spotlight preference');
      }
      const parsed = ToggleSpotlightBodySchema.parse(req.body);
      await setSpotlightOptIn({
        courseInstanceId: res.locals.course_instance.id,
        studentUserId: res.locals.user.id,
        kudosId: parsed.kudos_id,
        optIn: parsed.opt_in === 'true',
      });
      res.redirect(req.originalUrl);
      return;
    }

    if (!res.locals.authz_result.authorized_edit) {
      throw new HttpStatusError(403, 'Not authorized');
    }

    if (req.body.__action === 'grade' || req.body.__action === 'save') {
      if (res.locals.assessment.type === 'Exam') {
        if (res.locals.authz_result.time_limit_expired) {
          throw new HttpStatusError(
            403,
            'Time limit is expired, please go back and finish your assessment',
          );
        }
        if (
          req.body.__action === 'grade' &&
          !res.locals.assessment_question.allow_real_time_grading
        ) {
          throw new HttpStatusError(403, 'Real-time grading is not allowed for this question');
        }
      }
      const variant_id = await validateAndProcessSubmission(req, res);
      if (req.body.__action === 'grade' && res.locals.assessment.type === 'Homework') {
        await invalidateStudentGamificationCache(res.locals.course_instance.id, res.locals.user.id);
      }
      if (res.locals.assessment.type === 'Exam') {
        res.redirect(req.originalUrl);
      } else {
        res.redirect(
          `${res.locals.urlPrefix}/instance_question/${res.locals.instance_question.id}/?variant_id=${variant_id}`,
        );
      }
    } else if (req.body.__action === 'timeLimitFinish') {
      if (res.locals.assessment.type !== 'Exam') {
        throw new HttpStatusError(400, 'Only exams have a time limit');
      }
      // Only close if the timer expired due to time limit, not for access end
      if (!res.locals.assessment_instance_time_limit_expired) {
        return res.redirect(req.originalUrl);
      }

      await gradeAssessmentInstance({
        assessment_instance_id: res.locals.assessment_instance.id,
        user_id: res.locals.user.id,
        authn_user_id: res.locals.authn_user.id,
        requireOpen: true,
        close: true,
        ignoreGradeRateLimit: false,
        ignoreRealTimeGradingDisabled: false,
        client_fingerprint_id: res.locals.client_fingerprint_id,
      });

      res.redirect(
        `${res.locals.urlPrefix}/assessment_instance/${res.locals.assessment_instance.id}?timeLimitExpired=true`,
      );
    } else if (req.body.__action === 'attach_file') {
      const variant_id = await processFileUpload(req, res);
      res.redirect(
        `${res.locals.urlPrefix}/instance_question/${res.locals.instance_question.id}/?variant_id=${variant_id}`,
      );
    } else if (req.body.__action === 'attach_text') {
      const variant_id = await processTextUpload(req, res);
      res.redirect(
        `${res.locals.urlPrefix}/instance_question/${res.locals.instance_question.id}/?variant_id=${variant_id}`,
      );
    } else if (req.body.__action === 'delete_file') {
      const variant_id = await processDeleteFile(req, res);
      res.redirect(
        `${res.locals.urlPrefix}/instance_question/${res.locals.instance_question.id}/?variant_id=${variant_id}`,
      );
    } else if (req.body.__action === 'report_issue') {
      const variant_id = await reportIssueFromForm(req, res, true);
      res.redirect(
        `${res.locals.urlPrefix}/instance_question/${res.locals.instance_question.id}/?variant_id=${variant_id}`,
      );
    } else {
      // The 'regenerate_instance' action is handled in the
      // studentAssessmentAccess middleware, so it doesn't need to be handled
      // here.
      throw new HttpStatusError(400, `unknown __action: ${req.body.__action}`);
    }
  }),
);

router.get(
  '/variant/:unsafe_variant_id(\\d+)/submission/:unsafe_submission_id(\\d+)',
  typedAsyncHandler<'instance-question'>(async (req, res) => {
    const variant = await selectAndAuthzVariant({
      unsafe_variant_id: req.params.unsafe_variant_id,
      variant_course: res.locals.course,
      question_id: res.locals.question.id,
      course_instance_id: res.locals.course_instance.id,
      instance_question_id: res.locals.instance_question.id,
      authz_data: res.locals.authz_data,
      authn_user: res.locals.authn_user,
      user: res.locals.user,
      is_administrator: res.locals.is_administrator,
    });

    const panels = await renderPanelsForSubmission({
      unsafe_submission_id: req.params.unsafe_submission_id,
      course: res.locals.course,
      question: res.locals.question,
      instance_question: res.locals.instance_question,
      variant,
      user: res.locals.user,
      authn_user: res.locals.authn_user,
      urlPrefix: res.locals.urlPrefix,
      questionContext: res.locals.assessment.type === 'Exam' ? 'student_exam' : 'student_homework',
      authorizedEdit: res.locals.authz_result.authorized_edit,
      renderScorePanels: req.query.render_score_panels === 'true',
      groupRolePermissions: res.locals.group_role_permissions ?? null,
      authz_result: res.locals.authz_result,
    });
    res.json(panels);
  }),
);

router.get(
  '/',
  typedAsyncHandler<'instance-question'>(async (req, res) => {
    const independentScrolling = await features.enabledFromLocals(
      'question-hosting-update',
      res.locals,
    );
    let variant_id =
      res.locals.assessment.type === 'Exam' || typeof req.query.variant_id !== 'string'
        ? null
        : req.query.variant_id;

    const isAssessmentAvailable =
      res.locals.assessment_instance.open && res.locals.authz_result.active;

    const enabledTools = await selectEnabledToolsForInstanceQuestion({
      instance_question_id: res.locals.instance_question.id,
      assessment_id: res.locals.assessment.id,
    });

    if (variant_id === null && !isAssessmentAvailable) {
      // We can't generate a new variant in this case, so we
      // fetch and display the most recent non-broken variant.
      // If no such variant exists, we tell the user that a new variant
      // cannot be generated.
      const last_variant_id = await queryOptionalScalar(
        sql.select_last_variant_id,
        { instance_question_id: res.locals.instance_question.id },
        IdSchema,
      );
      if (last_variant_id == null) {
        res.status(403).send(
          StudentInstanceQuestion({
            independentScrolling,
            resLocals: res.locals,
            renderState: null,
            userCanDeleteAssessmentInstance: canDeleteAssessmentInstance(res.locals),
            enabledTools,
          }),
        );
        return;
      }

      // For exams, we leave variant_id as null; getAndRenderVariant will handle it.
      if (res.locals.assessment.type === 'Homework') {
        variant_id = last_variant_id;
      }
    }

    const renderState = await getAndRenderVariant(variant_id, null, res.locals);

    await logPageView('studentInstanceQuestion', req, res);
    const questionCopyTargets = await getQuestionCopyTargets({
      course: res.locals.course,
      is_administrator: res.locals.is_administrator,
      user: res.locals.user,
      authn_user: res.locals.authn_user,
      question: res.locals.question,
    });

    res.locals.instance_question_info.previous_variants = await selectVariantsByInstanceQuestion({
      assessment_instance_id: res.locals.assessment_instance.id,
      instance_question_id: res.locals.instance_question.id,
    });

    if (
      res.locals.group_config?.has_roles &&
      !res.locals.authz_data.has_course_instance_permission_view
    ) {
      assert(
        res.locals.assessment_instance.team_id !== null,
        'assessment_instance.team_id is null',
      );
      if (res.locals.instance_question_info.prev_instance_question.id != null) {
        res.locals.prev_instance_question_role_permissions = await getQuestionGroupPermissions(
          res.locals.instance_question_info.prev_instance_question.id,
          res.locals.assessment_instance.team_id,
          res.locals.authz_data.user.id,
        );
      }
      if (res.locals.instance_question_info.next_instance_question.id) {
        res.locals.next_instance_question_role_permissions = await getQuestionGroupPermissions(
          res.locals.instance_question_info.next_instance_question.id,
          res.locals.assessment_instance.team_id,
          res.locals.authz_data.user.id,
        );
      }
    }
    const assignedGrader = res.locals.instance_question.assigned_grader
      ? await selectUserById(res.locals.instance_question.assigned_grader)
      : null;
    const lastGrader = res.locals.instance_question.last_grader
      ? await selectUserById(res.locals.instance_question.last_grader)
      : null;

    const isHomework = res.locals.assessment.type === 'Homework' && !res.locals.lockdown_browser;
    const [
      stepperRows,
      questionStatsEnabled,
      microDelightEnabled,
      achievementsEnabled,
      xpLevelsEnabled,
      codeSpeedEnabled,
      taKudosEnabled,
    ] = await Promise.all([
      queryRows(
        sql.select_assessment_question_stepper,
        { assessment_instance_id: res.locals.assessment_instance.id },
        StepperQuestionRowSchema,
      ).catch(() => []),
      isHomework
        ? features.enabledFromLocals('student-question-stats', res.locals)
        : Promise.resolve(false),
      isHomework
        ? features.enabledFromLocals('student-micro-delight', res.locals)
        : Promise.resolve(false),
      isHomework
        ? features.enabledFromLocals('student-achievements', res.locals)
        : Promise.resolve(false),
      isHomework
        ? features.enabledFromLocals('student-xp-levels', res.locals)
        : Promise.resolve(false),
      isHomework
        ? features.enabledFromLocals('student-code-speed', res.locals)
        : Promise.resolve(false),
      isHomework
        ? features.enabledFromLocals('student-ta-kudos', res.locals)
        : Promise.resolve(false),
    ]);

    const stepperQuestions: StepperQuestionItem[] = stepperRows.map((row) => ({
      instanceQuestionId: row.instance_question_id,
      questionNumber: row.question_number,
      isCurrent: idsEqual(row.instance_question_id, res.locals.instance_question.id),
      isSolved: (row.highest_submission_score ?? 0) >= 0.9999 || row.score_perc >= 99.99,
      isPartial:
        (row.highest_submission_score ?? 0) < 0.9999 &&
        row.score_perc < 99.99 &&
        (row.number_attempts > 0 || row.score_perc > 0),
      isLocked:
        row.question_access_mode === 'blocked_sequence' ||
        row.question_access_mode === 'blocked_lockpoint',
    }));

    const isCurrentQuestionSolved =
      (res.locals.instance_question.highest_submission_score ?? 0) >= 0.9999 ||
      (res.locals.instance_question.score_perc ?? 0) >= 99.99;

    const latestSub = renderState.submissions.at(0) ?? null;
    if (latestSub?.graded_at && Date.now() - latestSub.graded_at.getTime() < 25_000) {
      await invalidateStudentGamificationCache(res.locals.course_instance.id, res.locals.user.id);
    }

    const assessmentDeadlinePassed = taKudosEnabled
      ? await isAssessmentDeadlinePassed(res.locals.assessment.id).catch(() => false)
      : false;

    const hasInlineFileEditor = Boolean(renderState.questionHtml.includes('file-editor-'));
    const showFileEditorIntegrityNotice =
      isHomework &&
      hasInlineFileEditor &&
      !res.locals.authz_data.authn_has_course_instance_permission_view;

    const isExternalCodingQuestion = res.locals.question.grading_method === 'External';
    const latestFeedbackResults =
      latestSub?.feedback &&
      typeof latestSub.feedback === 'object' &&
      'results' in latestSub.feedback &&
      latestSub.feedback.results &&
      typeof latestSub.feedback.results === 'object'
        ? (latestSub.feedback.results as Record<string, unknown>)
        : null;
    const latestCodeMetrics =
      latestFeedbackResults?.code_metrics && typeof latestFeedbackResults.code_metrics === 'object'
        ? (latestFeedbackResults.code_metrics as Record<string, unknown>)
        : null;
    const parsedLatestConstructs = z
      .array(z.object({ code: z.string(), line: z.coerce.number().int().default(1) }))
      .safeParse(latestCodeMetrics?.detected_constructs);

    const [
      questionStatsMap,
      gamificationProfile,
      efficiencyComparison,
      instanceKudos,
      spotlightSolutions,
      integrityPreset,
      efficiencyBundle,
      syllabusPolicy,
    ] = await Promise.all([
      questionStatsEnabled
        ? getAssessmentQuestionStats({
            assessmentId: res.locals.assessment.id,
            courseInstanceId: res.locals.course_instance.id,
          }).catch(() => null)
        : Promise.resolve(null),
      microDelightEnabled || achievementsEnabled || xpLevelsEnabled
        ? getStudentGamificationProfile({
            courseInstanceId: res.locals.course_instance.id,
            userId: res.locals.user.id,
            timezone: res.locals.course_instance.display_timezone,
          }).catch(() => null)
        : Promise.resolve(null),
      codeSpeedEnabled && isExternalCodingQuestion && isCurrentQuestionSolved
        ? getQuestionEfficiencyComparison({
            courseInstanceId: res.locals.course_instance.id,
            assessmentQuestionId: res.locals.assessment_question.id,
            userId: res.locals.user.id,
          }).catch(() => null)
        : Promise.resolve(null),
      taKudosEnabled
        ? getInstanceQuestionKudos({
            courseInstanceId: res.locals.course_instance.id,
            instanceQuestionId: res.locals.instance_question.id,
          }).catch(() => [])
        : Promise.resolve([]),
      taKudosEnabled && assessmentDeadlinePassed
        ? getCommunitySpotlightSolutions({
            courseInstanceId: res.locals.course_instance.id,
            assessmentQuestionId: res.locals.assessment_question.id,
            limit: 3,
          }).catch(() => [])
        : Promise.resolve([]),
      showFileEditorIntegrityNotice
        ? getAssessmentIntegrityPreset(res.locals.assessment.id)
        : Promise.resolve('standard_homework'),
      isHomework && isExternalCodingQuestion
        ? getCourseEfficiencyBundle(res.locals.course_instance.id).catch(() => null)
        : Promise.resolve(null),
      isHomework && isExternalCodingQuestion && (isCurrentQuestionSolved || latestSub !== null)
        ? getAssessmentSyllabusPolicy(res.locals.assessment.id).catch(() => null)
        : Promise.resolve(null),
    ]);

    const detectedConstructs =
      (parsedLatestConstructs.success && parsedLatestConstructs.data.length > 0
        ? parsedLatestConstructs.data
        : efficiencyComparison?.detectedConstructs) ?? [];
    const syllabusWarnings = syllabusPolicy
      ? matchSyllabusViolations(
          detectedConstructs,
          resolveEffectiveDisallowedConstructs(
            syllabusPolicy.allowedConstructs,
            syllabusPolicy.disallowedConstructs,
            syllabusPolicy.questionConstructOverrides[res.locals.question.id] ?? null,
          ),
        )
      : [];

    const craftStatus =
      isHomework && isExternalCodingQuestion && isCurrentQuestionSolved
        ? await getUserQuestionCraftStatus({
            assessmentId: res.locals.assessment.id,
            assessmentQuestionId: res.locals.assessment_question.id,
            questionId: res.locals.question.id,
            userId: res.locals.user.id,
            syllabusWarnings,
          }).catch(() => null)
        : null;

    const questionStat = questionStatsMap?.get(res.locals.assessment_question.id) ?? null;
    const isAssessmentCompleted =
      stepperQuestions.length > 0 && stepperQuestions.every((q) => q.isSolved);

    let delightConfig: QuestionDelightConfig | null = null;
    if (microDelightEnabled) {
      const latestSubmission = latestSub;
      const nextId = res.locals.instance_question_info.next_instance_question.id;
      const nextAccessible =
        nextId != null &&
        res.locals.instance_question_info.next_instance_question.question_access_mode !==
          'blocked_sequence' &&
        res.locals.instance_question_info.next_instance_question.question_access_mode !==
          'blocked_lockpoint' &&
        (res.locals.next_instance_question_role_permissions?.can_view ?? true);

      const solveRate = questionStat?.solveRatePerc ?? 100;
      const diffMultiplier =
        questionStat && questionStat.attemptedCount >= 5
          ? solveRate < 40
            ? 1.5
            : solveRate < 70
              ? 1.25
              : 1.0
          : 1.0;
      const isOneShot =
        (res.locals.instance_question.first_submission_score ?? 0) >= 0.9999 ||
        (res.locals.instance_question.number_attempts === 1 &&
          (res.locals.instance_question.highest_submission_score ?? 0) >= 0.9999);

      delightConfig = {
        courseInstanceId: res.locals.course_instance.id,
        instanceQuestionId: res.locals.instance_question.id,
        submissionId: latestSubmission?.id ?? null,
        scorePerc:
          latestSubmission?.score != null ? Math.round(latestSubmission.score * 100) : null,
        isOneShot,
        estimatedXp: Math.round(100 * diffMultiplier) + (isOneShot ? 35 : 0),
        nextQuestionUrl: nextAccessible
          ? `${res.locals.urlPrefix}/instance_question/${nextId}/`
          : null,
        level: xpLevelsEnabled && gamificationProfile ? gamificationProfile.level.level : null,
        levelTitle: xpLevelsEnabled && gamificationProfile ? gamificationProfile.level.title : null,
        assessmentId: res.locals.assessment.id,
        assessmentLabel: `${res.locals.assessment_set.abbreviation}${res.locals.assessment.number}`,
        assessmentCompleted: isAssessmentCompleted,
        beatsClassPerc: efficiencyComparison?.speedBeatsPerc ?? null,
        unlockedAchievements:
          achievementsEnabled && gamificationProfile
            ? gamificationProfile.achievements
                .filter((a) => a.earned)
                .map((a) => ({
                  id: a.id,
                  title: a.title,
                  description: a.description,
                  tier: a.tier,
                }))
            : [],
      };
    }

    res.send(
      StudentInstanceQuestion({
        independentScrolling,
        resLocals: res.locals,
        renderState,
        userCanDeleteAssessmentInstance: canDeleteAssessmentInstance(res.locals),
        assignedGrader,
        lastGrader,
        questionCopyTargets,
        enabledTools,
        stepperQuestions,
        questionStat,
        delightConfig,
        firstBloodOwner: gamificationProfile
          ? (gamificationProfile.firstBloodByAqId[res.locals.assessment_question.id] ?? null)
          : null,
        isFirstBloodPending: Boolean(
          gamificationProfile?.firstBloodPendingAqIds[res.locals.assessment_question.id],
        ),
        showFirstBloodBadge: isHomework && achievementsEnabled,
        nextUnlock:
          isHomework && achievementsEnabled && gamificationProfile
            ? gamificationProfile.nextUnlock
            : null,
        efficiencyComparison,
        craftStatus,
        efficiencyCrowns:
          efficiencyBundle?.crownsByAqId[res.locals.assessment_question.id] ?? null,
        instanceKudos,
        spotlightSolutions,
        assessmentDeadlinePassed,
        canAwardKudos:
          taKudosEnabled &&
          Boolean(res.locals.authz_data.has_course_instance_permission_view) &&
          renderState.submissions.length > 0,
        canToggleSpotlight:
          taKudosEnabled && idsEqual(res.locals.user.id, res.locals.authn_user.id),
        showFileEditorIntegrityNotice,
        integrityPreset,
        syllabusWarnings,
      }),
    );
  }),
);

export default router;
