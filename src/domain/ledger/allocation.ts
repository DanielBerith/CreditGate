import type { DateOnly } from "../common/dates.js";
import { round } from "../common/numbers.js";

export interface Payable {
  id: number;
  dueOn: DateOnly;
  outstanding: number;
}

export interface Spendable {
  id: number;
  date: DateOnly;
  unallocated: number;
}

export interface Allocated {
  creditId: number;
  invoiceId: number;
  amount: number;
}

/** Spends the oldest credit first, on the invoice that was due first. */
export function allocate(credits: readonly Spendable[], invoices: readonly Payable[]): Allocated[] {
  const allocations: Allocated[] = [];
  const queue = invoices
    .toSorted((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id)
    .map(({ id, outstanding }) => ({ id, outstanding }));
  for (const credit of credits.toSorted((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    let left = credit.unallocated;
    for (const invoice of queue) {
      const amount = Math.min(left, invoice.outstanding);
      if (amount > 0) {
        allocations.push({ creditId: credit.id, invoiceId: invoice.id, amount });
        invoice.outstanding = round(invoice.outstanding - amount);
        left = round(left - amount);
      }
    }
  }
  return allocations;
}
