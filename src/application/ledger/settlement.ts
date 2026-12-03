import type { Customer } from "../../domain/customers/customer.js";
import { allocate } from "../../domain/ledger/allocation.js";
import { accountOf, type Tx } from "../customers/accounts.js";

/** Uses the credit on account for unpaid invoices, the oldest first, and looks whether the account is still overdue. */
export function settle(tx: Tx, customer: Customer): void {
  tx.save();
  const invoices = new Map(tx.invoices.unpaid(customer.id).map((invoice) => [invoice.id, invoice]));
  const credits = new Map(tx.credits.withBalance(customer.id).map((credit) => [credit.id, credit]));
  const allocations = allocate(
    [...credits.values()].map((credit) => ({ id: credit.id, date: credit.state.date, unallocated: credit.unallocated })),
    [...invoices.values()].map((invoice) => ({ id: invoice.id, dueOn: invoice.state.dueOn, outstanding: invoice.outstanding })),
  );
  for (const { creditId, invoiceId, amount } of allocations) {
    const invoice = invoices.get(invoiceId);
    if (invoice) {
      credits.get(creditId)?.payFor(invoice, amount);
    }
  }
  customer.review(accountOf(tx, customer).overdue, tx.now);
}
