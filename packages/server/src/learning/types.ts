import type { StudyRun } from '@agenthub/shared';

export enum Phase {
  TEACHING = 'TEACHING',
  REVIEWING = 'REVIEWING',
  ASSIGNING = 'ASSIGNING',
  QUIZZING = 'QUIZZING',
  DAILY_REPORT = 'DAILY_REPORT',
}

export interface Lesson {
  day: number;
  title: string;
  raw: string;
  concepts: string[];
  examples: string[];
  practice: string[];
  acceptance: string[];
  rubric: string[];
}

export interface TaskItem {
  id: string;
  kind: 'practice' | 'algorithm' | 'guided';
  format?: 'python' | 'text';
  requirement?: string;
  text: string;
  done: boolean;
  path?: string;
  fn?: string;
  cases?: { input: number[]; expected: number | number[] }[];
}

export interface StudyContext {
  week: number;
  day: number; // Absolute D1–D28, including weekly outlines with local day numbers.
  step: string;
  goal: string;
  preferences: string[];
  completed: string[];
  lastScore: number | null;
  difficulties: string[];
  recentLog: string;
  mainline: string;
  boundaries: string[];
  tree: string[];
  route: { week: number; day: number; tasks: string[] }[];
  lesson: Lesson;
  pending: string[];
  acceptance: string[];
  warnings: string[];
}

export type RunResult = StudyRun;

export interface QuizQuestion {
  prompt: string;
  points: number;
  kind: 'run' | 'concept' | 'debug' | 'command' | 'guided';
  criteria: string[];
}

export interface GradingResult {
  scores: { question: string; points: number; earned: number; feedback: string }[];
  total: number;
  comment: string;
}

export interface DailyReport {
  date: string;
  week: number;
  day: number;
  minutes: number;
  outputs: RunResult[];
  independent: string[];
  grading: GradingResult;
  difficulties: string[];
  pace: '快' | '正常' | '慢';
  basis: string;
  next: string[];
  nextAction: string;
}

export interface StudySession {
  phase: Phase;
  tutorProfileId?: string;
  day: number;
  started: number;
  tasks: TaskItem[];
  taught: string[];
  mistakes: Record<string, number>;
  runs: RunResult[];
  inline?: { source: string; week: number };
  quizId?: string;
  dialogue?: { learner: string; tutor: string }[];
  quiz: QuizQuestion[];
  passMark?: number;
  answers: Record<string, string>;
  report?: DailyReport;
}
