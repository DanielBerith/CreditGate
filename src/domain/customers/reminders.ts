import { daysBetween, type DateOnly } from "../common/dates.js";

export const ReminderStages = ["None", "First", "Second", "Final"] as const;
export type ReminderStage = (typeof ReminderStages)[number];

/** Days an account has to be overdue for each stage. */
export const StageAfterDays: Record<ReminderStage, number> = { None: 0, First: 7, Second: 21, Final: 35 };

/** Days a customer gets to respond before the next stage. */
export const DaysBetweenStages = 7;

/** One stage at a time, and back to none only when nothing is overdue any more. */
export function nextStage(stage: ReminderStage, changedOn: DateOnly | null, overdueDays: number, today: DateOnly): ReminderStage {
  if (overdueDays === 0) {
    return "None";
  }
  const next = ReminderStages[ReminderStages.indexOf(stage) + 1];
  const isTooSoon = stage !== "None" && changedOn !== null && daysBetween(changedOn, today) < DaysBetweenStages;
  return next && overdueDays >= StageAfterDays[next] && !isTooSoon ? next : stage;
}
