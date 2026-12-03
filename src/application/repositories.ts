import type { DateOnly } from "../domain/common/dates.js";
import { NotFoundError } from "../domain/common/errors.js";
import type { Customer } from "../domain/customers/customer.js";
import type { ReminderStage } from "../domain/customers/reminders.js";
import type { OpenInvoice } from "../domain/ledger/aging.js";
import type { Credit, CreditKind, CreditStatus } from "../domain/ledger/credit.js";
import type { Invoice } from "../domain/ledger/invoice.js";
import type { OrderStatus, SalesOrder } from "../domain/orders/sales-order.js";
import type { AuditRepositories } from "./audit/audit-service.js";
import type { PageRequest, Paged } from "./common/paging.js";
import type { UnitOfWork } from "./common/ports.js";

export interface CustomerFilter extends PageRequest {
  search?: string | undefined;
  isActive?: boolean | undefined;
  isOverdue?: boolean | undefined;
  reminderStage?: ReminderStage | undefined;
}

export interface CustomerRepository {
  get(id: number): Customer | undefined;
  byIds(ids: readonly number[]): Map<number, Customer>;
  codeTaken(code: string): boolean;
  list(filter: CustomerFilter): Paged<Customer>;
  all(): Customer[];
  add(customer: Customer): Customer;
}

export interface InvoiceFilter extends PageRequest {
  customerId?: number | undefined;
  isPaid?: boolean | undefined;
  /** Only unpaid invoices that were due before this date. */
  overdueOn?: DateOnly | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

export interface InvoiceRepository {
  get(id: number): Invoice | undefined;
  byIds(ids: readonly number[]): Map<number, Invoice>;
  count(): number;
  list(filter: InvoiceFilter): Paged<Invoice>;
  unpaid(customerId: number): Invoice[];
  issuedUpTo(customerId: number, date: DateOnly): Invoice[];
  /** What was still unpaid at the end of a date, by customer. */
  openOn(date: DateOnly, customerId?: number): Map<number, OpenInvoice[]>;
  /** The total invoiced in a period. */
  total(from: DateOnly, to: DateOnly): number;
  add(invoice: Invoice): Invoice;
}

export interface CreditFilter extends PageRequest {
  customerId?: number | undefined;
  kind?: CreditKind | undefined;
  status?: CreditStatus | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

export interface CreditRepository {
  get(id: number): Credit | undefined;
  list(filter: CreditFilter): Paged<Credit>;
  /** Credits with something left to use for an invoice. */
  withBalance(customerId: number): Credit[];
  postedUpTo(customerId: number, date: DateOnly): Credit[];
  /** Credit not used for an invoice at the end of a date, by customer. */
  onAccount(date: DateOnly, customerId?: number): Map<number, number>;
  add(credit: Credit): Credit;
}

export interface OrderFilter extends PageRequest {
  customerId?: number | undefined;
  status?: OrderStatus | undefined;
}

export interface OrderRepository {
  get(id: number): SalesOrder | undefined;
  count(): number;
  list(filter: OrderFilter): Paged<SalesOrder>;
  held(customerId: number): SalesOrder[];
  /** The total of the open orders by customer. */
  openTotals(customerId?: number): Map<number, number>;
  add(order: SalesOrder): SalesOrder;
}

export interface Repositories extends AuditRepositories {
  customers: CustomerRepository;
  invoices: InvoiceRepository;
  credits: CreditRepository;
  orders: OrderRepository;
}

export type AppUnitOfWork = UnitOfWork<Repositories>;

export function found<T>(value: T | undefined, entityName: string, key: number | string): T {
  if (value === undefined) {
    throw new NotFoundError(entityName, key);
  }
  return value;
}
