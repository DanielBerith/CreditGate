import { dateOf } from "../../domain/common/dates.js";
import { accountOn, type Account } from "../../domain/customers/account.js";
import type { Customer } from "../../domain/customers/customer.js";
import type { Transaction } from "../common/ports.js";
import type { Repositories } from "../repositories.js";

export type Tx = Transaction<Repositories>;

/** Where every customer stands today, or only one of them. */
export function accountsOf(tx: Tx, customers: readonly Customer[]): Map<number, Account> {
  const today = dateOf(tx.now);
  const only = customers.length === 1 ? customers[0]?.id : undefined;
  const invoices = tx.invoices.openOn(today, only);
  const onAccount = tx.credits.onAccount(today, only);
  const openOrders = tx.orders.openTotals(only);
  return new Map(
    customers.map(({ id, state }) => {
      const facts = {
        creditLimit: state.creditLimit,
        invoices: invoices.get(id) ?? [],
        onAccount: onAccount.get(id) ?? 0,
        openOrders: openOrders.get(id) ?? 0,
      };
      return [id, accountOn(facts, today)];
    }),
  );
}

export function accountOf(tx: Tx, customer: Customer): Account {
  tx.save();
  return accountsOf(tx, [customer]).get(customer.id) as Account;
}
