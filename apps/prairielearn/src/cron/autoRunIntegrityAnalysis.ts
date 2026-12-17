import { z } from 'zod';

import { logger } from '@prairielearn/logger';
import { loadSqlEquiv, queryRows } from '@prairielearn/postgres';
import { IdSchema } from '@prairielearn/zod';

import { runAssessmentIntegrityAnalysisSync } from '../lib/assessment-integrity.js';

const sql = loadSqlEquiv(import.meta.url);

const CandidateAssessmentSchema = z.object({
  assessment_id: IdSchema,
  course_path: z.string(),
  trigger_source: z.enum(['auto_cron', 'post_deadline']),
});

export async function run() {
  const candidates = await queryRows(
    sql.select_assessments_needing_integrity_analysis,
    {},
    CandidateAssessmentSchema,
  );
  if (candidates.length === 0) return;

  for (const candidate of candidates) {
    try {
      logger.verbose('autoRunIntegrityAnalysis: running integrity analysis', candidate);
      await runAssessmentIntegrityAnalysisSync({
        assessmentId: candidate.assessment_id,
        coursePath: candidate.course_path,
        triggerSource: candidate.trigger_source,
      });
    } catch (err) {
      logger.error('autoRunIntegrityAnalysis: failed for assessment', {
        assessmentId: candidate.assessment_id,
        triggerSource: candidate.trigger_source,
        err,
      });
    }
  }
}
