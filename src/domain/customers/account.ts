import type { DateOnly } from "../common/dates.js";
import { round, sumBy } from "../common/numbers.js";
import { overdueOn, type OpenInvoice, type Overdue } from "../ledger/aging.js";

export interface Account {
  creditLimit: number;
  unpaidInvoices: number;
  openOrders: number;
  /** Unpaid invoices plus open orders. */
  exposure: number;
  /** Payments and credit notes not used for an invoice yet. They don't lower the exposure. */
  onAccount: number;
  /** What the customer can still order. */
  available: number;
  overdue: Overdue;
}

export interface AccountFacts {
  creditLimit: number;
  invoices: readonly OpenInvoice[];
  openOrders: number;
  onAccount: number;
}

export function accountOn(facts: AccountFacts, today: DateOnly): Account {
  const { creditLimit, invoices, openOrders, onAccount } = facts;
  const unpaidInvoices = sumBy(invoices, (invoice) => invoice.outstanding);
  const exposure = round(unpaidInvoices + openOrders);
  return {
    creditLimit,
    unpaidInvoices,
    openOrders,
    exposure,
    onAccount,
    available: round(creditLimit - exposure),
    overdue: overdueOn(invoices, today),
  };
}
