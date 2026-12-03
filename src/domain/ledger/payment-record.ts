import { daysBetween, type DateOnly } from "../common/dates.js";
import { round, sum } from "../common/numbers.js";
import type { Invoice } from "./invoice.js";

export interface PaymentRecord {
  invoices: number;
  late: number;
  /** Days from the invoice to its last payment. */
  averageDaysToPay: number | null;
  /** Days after the due date, over the late invoices only. */
  averageDaysLate: number | null;
}

/** How fast paid invoices were settled, for those settled between two dates. */
export function paymentRecord(paid: readonly Invoice[], from: DateOnly, to: DateOnly): PaymentRecord {
  const settled = paid.flatMap(({ state: { issuedOn, dueOn, lastPaidOn } }) =>
    lastPaidOn === null || lastPaidOn < from || lastPaidOn > to
      ? []
      : [{ days: daysBetween(issuedOn, lastPaidOn), daysLate: Math.max(0, daysBetween(dueOn, lastPaidOn)) }],
  );
  const late = settled.filter((invoice) => invoice.daysLate > 0);
  return {
    invoices: settled.length,
    late: late.length,
    averageDaysToPay: average(settled.map((invoice) => invoice.days)),
    averageDaysLate: average(late.map((invoice) => invoice.daysLate)),
  };
}

function average(days: readonly number[]): number | null {
  return days.length === 0 ? null : round(sum(days) / days.length, 1);
}
