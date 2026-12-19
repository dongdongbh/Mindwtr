import {
  getDailyReviewBuckets,
  getWeeklyReviewBuckets,
  type AppSettings,
  type Project as CoreProject,
  type Task as CoreTask,
} from '@mindwtr/core';

import type { Project, Section, Task } from './queries.js';
import { clampMcpTaskListLimit } from './task-domain.js';

export type ReviewSnapshot = {
  tasks: Task[];
  projects: Project[];
  sections: Section[];
  settings: Pick<AppSettings, 'weekStart'> | null;
};

type CappedList<Item> = { count: number; items: Item[] };

const capped = <Item>(items: Item[], limit: number): CappedList<Item> => ({ count: items.length, items: items.slice(0, limit) });

export const buildReviewSummary = (
  snapshot: ReviewSnapshot,
  options: { now?: Date; limit?: number } = {},
) => {
  const now = options.now ?? new Date();
  const limit = clampMcpTaskListLimit(options.limit);
  const tasks = snapshot.tasks.filter((task) => !task.deletedAt) as CoreTask[];
  const projects = snapshot.projects.filter((project) => !project.deletedAt) as CoreProject[];
  const sections = snapshot.sections.filter((section) => !section.deletedAt);
  const weekly = getWeeklyReviewBuckets(tasks, projects, { now, sections, weekStart: snapshot.settings?.weekStart });
  const daily = getDailyReviewBuckets(tasks, projects, { now, sections });
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  const completed = weekly.weekRecap.projects
    .flatMap((group) => group.tasks)
    .map(({ id, title }) => ({ id, title, completedAt: taskById.get(id)?.completedAt }))
    .sort((left, right) => (right.completedAt ?? '').localeCompare(left.completedAt ?? ''));

  return {
    generatedAt: now.toISOString(),
    completedThisWeek: { since: weekly.weekRecap.start.toISOString(), ...capped(completed, limit) },
    overdue: capped(daily.overdue.map(({ id, title, dueDate }) => ({ id, title, dueDate })), limit),
    staleWaiting: capped(
      weekly.staleItems
        .filter((item) => item.status === 'waiting')
        .map(({ id, title, daysStale }) => ({ id, title, daysStale, updatedAt: taskById.get(id)?.updatedAt })),
      limit,
    ),
    projectsWithoutNextAction: capped(
      weekly.projectEntries.filter((entry) => entry.nextActionState === 'none').map(({ project }) => ({ id: project.id, title: project.title })),
      limit,
    ),
    upcoming: capped(
      weekly.calendarItems.map(({ task, kind }) => ({ id: task.id, title: task.title, kind, date: kind === 'due' ? task.dueDate : task.startTime })),
      limit,
    ),
    ...(snapshot.settings ? {} : {
      notes: ["This backend does not expose settings, so completedThisWeek starts on the server's system week start (the app default), not on the Week starts on setting."],
    }),
  };
};
