import type { StudyExercise, StudyRun } from '@agenthub/shared';

export function quizProgress(answers: string[]) {
  const skipped: number[] = [];
  const empty: number[] = [];
  answers.forEach((answer, i) => {
    if (!answer.trim()) empty.push(i);
    else if (answer.trim() === '跳过') skipped.push(i);
  });
  return { skipped, empty, answered: answers.length - skipped.length - empty.length };
}

export function practiceFeedback(run: StudyRun, examples: StudyExercise['examples'], prediction: string) {
  const output = run.stdout;
  if (run.timedOut || run.exit_code !== 0) return { output };
  if (!examples?.length) {
    return { output, predictionMatches: prediction.trim() ? prediction.trim() === (output.trim() || '空') : undefined };
  }
  const marker = 'OVIS_CASES=';
  const start = output.lastIndexOf(marker);
  if (start < 0) return { output };
  try {
    const actual: unknown = JSON.parse(output.slice(start + marker.length));
    if (!Array.isArray(actual) || actual.length !== examples.length) return { output };
    const cases = examples.map(({ input, expected }, i) => ({
      input, expected, actual: actual[i], passed: JSON.stringify(expected) === JSON.stringify(actual[i]),
    }));
    if (cases.every(c => c.passed) && output.slice(start + marker.length).trim() !== JSON.stringify(actual)) return { output };
    return { output: output.slice(0, start), cases };
  } catch {
    return { output };
  }
}
