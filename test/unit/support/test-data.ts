import { expect } from "vitest";
import { BusinessRuleError } from "../../../src/domain/common/errors.js";
import type { Account } from "../../../src/domain/customers/account.js";
import { Customer, type CustomerDetails } from "../../../src/domain/customers/customer.js";
import { Credit, type CreditDetails } from "../../../src/domain/ledger/credit.js";
import { Invoice } from "../../../src/domain/ledger/invoice.js";
import { SalesOrder } from "../../../src/domain/orders/sales-order.js";

/** Monday 16 March 2026, 09:00 UTC. */
export const Now = new Date("2026-03-16T09:00:00Z");
export const Today = "2026-03-16";

export function on(date: string): Date {
  return new Date(`${date}T09:00:00Z`);
}

export const Details: CustomerDetails = {
  name: "Customer A",
  email: "user1@example.com",
  creditLimit: 10_000,
  termsDays: 30,
  overdueDaysAllowed: 14,
};

export function customer(overrides: Partial<CustomerDetails> = {}): Customer {
  const created = Customer.create("CUST-A", { ...Details, ...overrides }, Now);
  created.assignId(7);
  return created;
}

let lastId = 0;

/** An invoice on terms of 30 days. */
export function invoice(amount: number, issuedOn = "2026-03-01"): Invoice {
  const id = ++lastId;
  const issued = Invoice.issue(id, { customerId: 7, orderId: null, issuedOn, amount, reference: null }, 30, Now);
  issued.assignId(id);
  return issued;
}

export function credit(amount: number, overrides: Partial<CreditDetails> = {}): Credit {
  const details: CreditDetails = { customerId: 7, kind: "Payment", date: "2026-03-10", amount, reference: "Bank 100" };
  const posted = Credit.post({ ...details, ...overrides }, "user1", Now);
  posted.assignId(++lastId);
  return posted;
}

export function order(amount = 500): SalesOrder {
  const placed = SalesOrder.place(12, 7, amount, "Job 1001", "user1", Now);
  placed.assignId(5);
  return placed;
}

/** An account with 4,000 of the 10,000 in use and nothing overdue. */
export function account(overrides: Partial<Account> = {}): Account {
  return {
    creditLimit: 10_000,
    unpaidInvoices: 3_000,
    openOrders: 1_000,
    exposure: 4_000,
    onAccount: 0,
    available: 6_000,
    overdue: { amount: 0, days: 0 },
    ...overrides,
  };
}

/** Runs <act> and returns the code of the rule it broke. */
export function brokenRule(act: () => unknown): string {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(BusinessRuleError);
    return (error as BusinessRuleError).code;
  }
  throw new Error("No rule was broken.");
}
