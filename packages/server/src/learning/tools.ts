import { z } from 'zod';
import { readWorkspaceFile, scanWorkspace } from './workspace.js';
import { runInlineCode, runLearnerCode } from './runner.js';
import { recordDailyAssessment, snapshot } from './progress.js';
import { Phase, type StudySession } from './types.js';

// Local capabilities are bound to a verified root and a live turn. Do not
// publish these to the cross-device MCP endpoint or accept model-supplied grades.
export function studyTools(root: string, signal: AbortSignal) {
  const file = z.string().min(1).max(400);
  return {
    read_workspace_file: (name: string) => readWorkspaceFile(root, file.parse(name)),
    get_current_progress: () => scanWorkspace(root),
    run_learner_code: (name: string, tree: string[], task?: StudySession['tasks'][number]) =>
      runLearnerCode(root, file.parse(name), tree, signal, task),
    run_inline_code: (source: string, week: number, tree: string[], task?: StudySession['tasks'][number]) =>
      runInlineCode(root, source, week, tree, signal, task),
    record_daily_assessment: (session: StudySession, before: ReturnType<typeof snapshot>, save: () => void) => {
      signal.throwIfAborted();
      if (session.phase !== Phase.DAILY_REPORT || !session.report || session.quiz.length < 3 ||
          !session.quiz.every((_, i) => session.answers[i + 1])) throw new Error('尚未完成测评');
      recordDailyAssessment(root, session.report, before, save);
    },
  };
}
