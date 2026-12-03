import { daysBetween, type DateOnly } from "../common/dates.js";
import { round, sumBy } from "../common/numbers.js";

export interface OpenInvoice {
  id: number;
  customerId: number;
  number: string;
  dueOn: DateOnly;
  outstanding: number;
}

/** Unpaid amounts by how many days they are overdue. */
export interface AgedDebt {
  current: number;
  days1To30: number;
  days31To60: number;
  days61To90: number;
  over90: number;
  total: number;
}

export function ageDebt(invoices: readonly OpenInvoice[], asOf: DateOnly): AgedDebt {
  const between = (from: number, to: number) =>
    sumBy(
      invoices.filter(({ dueOn }) => {
        const days = daysBetween(dueOn, asOf);
        return days >= from && days <= to;
      }),
      (invoice) => invoice.outstanding,
    );
  return {
    current: between(-Infinity, 0),
    days1To30: between(1, 30),
    days31To60: between(31, 60),
    days61To90: between(61, 90),
    over90: between(91, Infinity),
    total: sumBy(invoices, (invoice) => invoice.outstanding),
  };
}

export function addAged(debts: readonly AgedDebt[]): AgedDebt {
  const add = (bucket: keyof AgedDebt) => sumBy(debts, (debt) => debt[bucket]);
  return {
    current: add("current"),
    days1To30: add("days1To30"),
    days31To60: add("days31To60"),
    days61To90: add("days61To90"),
    over90: add("over90"),
    total: add("total"),
  };
}

export interface Overdue {
  amount: number;
  /** Days the oldest unpaid invoice is overdue, or 0. */
  days: number;
}

export function overdueOn(invoices: readonly OpenInvoice[], today: DateOnly): Overdue {
  const late = invoices.filter((invoice) => invoice.dueOn < today);
  return {
    amount: round(sumBy(late, (invoice) => invoice.outstanding)),
    days: Math.max(0, ...late.map((invoice) => daysBetween(invoice.dueOn, today))),
  };
}
