import { addDays, type DateOnly } from "../common/dates.js";
import { round, sumBy } from "../common/numbers.js";
import type { CreditState } from "./credit.js";
import type { InvoiceState } from "./invoice.js";

export const EntryTypes = ["Invoice", "Payment", "CreditNote", "Reversal"] as const;
export type EntryType = (typeof EntryTypes)[number];

export interface LedgerEntry {
  date: DateOnly;
  type: EntryType;
  reference: string;
  /** What it adds to the balance. */
  amount: number;
}

export interface Statement {
  opening: number;
  lines: (LedgerEntry & { balance: number })[];
  invoiced: number;
  credited: number;
  closing: number;
}

export function ledgerEntries(invoices: readonly InvoiceState[], credits: readonly CreditState[]): LedgerEntry[] {
  const invoiced = invoices.map(({ issuedOn, number, amount }): LedgerEntry => ({
    date: issuedOn,
    type: "Invoice",
    reference: number,
    amount,
  }));
  const credited = credits.flatMap(({ date, kind, reference, amount, reversedOn }): LedgerEntry[] => [
    { date, type: kind, reference, amount: -amount },
    ...(reversedOn === null ? [] : [{ date: reversedOn, type: "Reversal" as const, reference, amount }]),
  ]);
  return [...invoiced, ...credited];
}

/** What happened on an account in a period, with the balance after each line. */
export function buildStatement(entries: readonly LedgerEntry[], from: DateOnly, to: DateOnly): Statement {
  const order = ({ date, type }: LedgerEntry) => `${date} ${EntryTypes.indexOf(type)}`;
  const opening = sumBy(
    entries.filter((entry) => entry.date < from),
    (entry) => entry.amount,
  );
  let balance = opening;
  const lines = entries
    .filter((entry) => entry.date >= from && entry.date < addDays(to, 1))
    .toSorted((a, b) => order(a).localeCompare(order(b)))
    .map((entry) => {
      balance = round(balance + entry.amount);
      return { ...entry, balance };
    });
  const invoiced = sumBy(lines, (line) => (line.type === "Invoice" ? line.amount : 0));
  return { opening, lines, invoiced, credited: round(opening + invoiced - balance), closing: balance };
}
