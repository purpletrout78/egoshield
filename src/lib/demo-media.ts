import type { PovTask, TaskCategory } from "@/types/egoshield";

export interface TaskDemoMedia {
  videoUrl: string;
  posterUrl: string;
  shortLabel: string;
  caption: string;
}

const DEMO_BY_TASK_ID: Record<string, TaskDemoMedia> = {
  task_laundry_01: {
    videoUrl: "/demos/task_laundry_01.mp4",
    posterUrl: "/demos/task_laundry_01.jpg",
    shortLabel: "Folding Laundry",
    caption: "Chest-mount POV · Folding cotton t-shirt on wooden table",
  },
  task_dishwashing_02: {
    videoUrl: "/demos/task_dishwashing_02.mp4",
    posterUrl: "/demos/task_dishwashing_02.jpg",
    shortLabel: "Washing Dishes",
    caption: "Chest-mount POV · Scrubbing, rinsing & racking ceramic plate",
  },
  task_workbench_04: {
    videoUrl: "/demos/task_workbench_04.mp4",
    posterUrl: "/demos/task_workbench_04.jpg",
    shortLabel: "Workbench Tools",
    caption: "Chest-mount POV · Aligning steel bracket & tightening hex bolt",
  },
};

const DEMO_BY_CATEGORY: Record<TaskCategory, TaskDemoMedia> = {
  Laundry: DEMO_BY_TASK_ID.task_laundry_01,
  Cleaning: DEMO_BY_TASK_ID.task_dishwashing_02,
  Kitchen: DEMO_BY_TASK_ID.task_dishwashing_02,
  Workshop: DEMO_BY_TASK_ID.task_workbench_04,
  Organizing: DEMO_BY_TASK_ID.task_laundry_01,
};

export function getDemoMediaForTask(
  task: Pick<PovTask, "id" | "category">
): TaskDemoMedia {
  return (
    DEMO_BY_TASK_ID[task.id] ??
    DEMO_BY_CATEGORY[task.category] ??
    DEMO_BY_TASK_ID.task_laundry_01
  );
}

export const SHOWCASE_DEMOS: Array<
  TaskDemoMedia & {
    taskId: string;
    title: string;
    ratePerMinUsd: number;
    category: TaskCategory;
  }
> = [
  {
    taskId: "task_laundry_01",
    title: "Folding Mixed Laundry",
    ratePerMinUsd: 0.55,
    category: "Laundry",
    ...DEMO_BY_TASK_ID.task_laundry_01,
  },
  {
    taskId: "task_dishwashing_02",
    title: "Dishwashing & Sink Prep",
    ratePerMinUsd: 0.62,
    category: "Cleaning",
    ...DEMO_BY_TASK_ID.task_dishwashing_02,
  },
  {
    taskId: "task_workbench_04",
    title: "Hand-Tool Workbench Assembly",
    ratePerMinUsd: 0.75,
    category: "Workshop",
    ...DEMO_BY_TASK_ID.task_workbench_04,
  },
];
