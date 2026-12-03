import { Customer } from "../../domain/customers/customer.js";
import type { ReminderStage } from "../../domain/customers/reminders.js";
import { Allocation, Credit, type CreditKind, type CreditStatus } from "../../domain/ledger/credit.js";
import { Invoice } from "../../domain/ledger/invoice.js";
import type { HoldReason } from "../../domain/orders/credit-check.js";
import { SalesOrder, type OrderStatus } from "../../domain/orders/sales-order.js";
import type { AggregateMapping, ChildMapping } from "./change-tracker.js";
import { allocations, credits, customers, invoices, salesOrders } from "./schema.js";

export const customerMapping: AggregateMapping<Customer> = {
  entityType: "Customer",
  table: customers,
  row: (customer) => {
    const { id: _id, version: _version, ...s } = customer.state;
    return { ...s, createdAt: s.createdAt.toISOString() };
  },
};

export function restoreCustomer(row: typeof customers.$inferSelect): Customer {
  return Customer.restore({ ...row, reminderStage: row.reminderStage as ReminderStage, createdAt: new Date(row.createdAt) });
}

export const orderMapping: AggregateMapping<SalesOrder> = {
  entityType: "SalesOrder",
  table: salesOrders,
  row: (order) => {
    const { id: _id, version: _version, ...s } = order.state;
    return { ...s, holdReasons: JSON.stringify(s.holdReasons) };
  },
};

export function restoreOrder(row: typeof salesOrders.$inferSelect): SalesOrder {
  return SalesOrder.restore({ ...row, status: row.status as OrderStatus, holdReasons: JSON.parse(row.holdReasons) as HoldReason[] });
}

export const invoiceMapping: AggregateMapping<Invoice> = {
  entityType: "Invoice",
  table: invoices,
  row: (invoice) => {
    const { id: _id, version: _version, ...s } = invoice.state;
    return s;
  },
};

export function restoreInvoice(row: typeof invoices.$inferSelect): Invoice {
  return Invoice.restore(row);
}

const allocationMapping: ChildMapping<Credit> = {
  entityType: "Allocation",
  table: allocations,
  rows: (credit) => credit.allocations.map((allocation) => ({ entity: allocation, row: { creditId: credit.id, ...allocation.state } })),
};

export const creditMapping: AggregateMapping<Credit> = {
  entityType: "Credit",
  table: credits,
  row: (credit) => {
    const { id: _id, version: _version, ...s } = credit.state;
    return s;
  },
  children: [allocationMapping],
};

export function restoreCredit(row: typeof credits.$inferSelect, allocated: readonly (typeof allocations.$inferSelect)[]): Credit {
  return Credit.restore(
    { ...row, kind: row.kind as CreditKind, status: row.status as CreditStatus },
    allocated.map(({ id, creditId: _credit, ...allocation }) => new Allocation(id, allocation)),
  );
}
