import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { paged, pageWindow, type Paged } from "../../application/common/paging.js";
import type {
  CreditFilter,
  CreditRepository,
  CustomerFilter,
  CustomerRepository,
  InvoiceFilter,
  InvoiceRepository,
  OrderFilter,
  OrderRepository,
  Repositories,
} from "../../application/repositories.js";
import type { DateOnly } from "../../domain/common/dates.js";
import type { AggregateRoot } from "../../domain/common/entity.js";
import { round } from "../../domain/common/numbers.js";
import type { Customer } from "../../domain/customers/customer.js";
import type { OpenInvoice } from "../../domain/ledger/aging.js";
import type { Credit } from "../../domain/ledger/credit.js";
import type { Invoice } from "../../domain/ledger/invoice.js";
import type { SalesOrder } from "../../domain/orders/sales-order.js";
import { SqliteAuditRepository } from "./audit-repository.js";
import {
  creditMapping,
  customerMapping,
  invoiceMapping,
  orderMapping,
  restoreCredit,
  restoreCustomer,
  restoreInvoice,
  restoreOrder,
} from "./mappings.js";
import { allOf, contains, countRows, groupBy, Repository } from "./repository.js";
import { allocations, credits, customers, invoices, salesOrders } from "./schema.js";
import type { RepositoryContext } from "./unit-of-work.js";

function byId<A extends AggregateRoot>(aggregates: readonly A[]): Map<number, A> {
  return new Map(aggregates.map((a) => [a.id, a]));
}

export class SqliteCustomerRepository extends Repository<Customer> implements CustomerRepository {
  protected readonly mapping = customerMapping;

  get(id: number): Customer | undefined {
    return this.byIds([id]).get(id);
  }

  byIds(ids: readonly number[]): Map<number, Customer> {
    return byId(
      this.#restore(
        this.db
          .select()
          .from(customers)
          .where(inArray(customers.id, [...new Set(ids)]))
          .all(),
      ),
    );
  }

  all(): Customer[] {
    return this.#restore(this.db.select().from(customers).orderBy(asc(customers.code)).all());
  }

  codeTaken(code: string): boolean {
    return countRows(this.db, customers, eq(customers.code, code)) > 0;
  }

  list(filter: CustomerFilter): Paged<Customer> {
    const c = customers;
    const condition = allOf([
      filter.search ? or(contains(c.code, filter.search), contains(c.name, filter.search)) : undefined,
      filter.isActive === undefined ? undefined : eq(c.isActive, filter.isActive),
      filter.isOverdue === undefined ? undefined : eq(c.isOverdue, filter.isOverdue),
      filter.reminderStage === undefined ? undefined : eq(c.reminderStage, filter.reminderStage),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(c).where(condition).orderBy(asc(c.code)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, c, condition));
  }

  #restore(rows: readonly (typeof customers.$inferSelect)[]): Customer[] {
    return rows.map((row) => this.loaded(row.id, () => restoreCustomer(row)));
  }
}

export class SqliteInvoiceRepository extends Repository<Invoice> implements InvoiceRepository {
  protected readonly mapping = invoiceMapping;

  get(id: number): Invoice | undefined {
    return this.byIds([id]).get(id);
  }

  byIds(ids: readonly number[]): Map<number, Invoice> {
    return byId(
      this.#restore(
        this.db
          .select()
          .from(invoices)
          .where(inArray(invoices.id, [...new Set(ids)]))
          .all(),
      ),
    );
  }

  count(): number {
    return countRows(this.db, invoices, undefined);
  }

  unpaid(customerId: number): Invoice[] {
    const i = invoices;
    return this.#restore(
      this.db
        .select()
        .from(i)
        .where(and(eq(i.customerId, customerId), lt(i.paid, i.amount)))
        .all(),
    );
  }

  issuedUpTo(customerId: number, date: DateOnly): Invoice[] {
    const i = invoices;
    return this.#restore(
      this.db
        .select()
        .from(i)
        .where(and(eq(i.customerId, customerId), lte(i.issuedOn, date)))
        .orderBy(asc(i.id))
        .all(),
    );
  }

  list(filter: InvoiceFilter): Paged<Invoice> {
    const i = invoices;
    const condition = allOf([
      filter.customerId === undefined ? undefined : eq(i.customerId, filter.customerId),
      filter.isPaid === undefined ? undefined : filter.isPaid ? eq(i.paid, i.amount) : lt(i.paid, i.amount),
      filter.overdueOn === undefined ? undefined : and(lt(i.paid, i.amount), lt(i.dueOn, filter.overdueOn)),
      filter.from === undefined ? undefined : gte(i.issuedOn, filter.from),
      filter.to === undefined ? undefined : lte(i.issuedOn, filter.to),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(i).where(condition).orderBy(desc(i.issuedOn), desc(i.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, i, condition));
  }

  openOn(date: DateOnly, customerId?: number): Map<number, OpenInvoice[]> {
    const [i, a] = [invoices, allocations];
    const paid = sql<number>`coalesce(sum(${a.amount}), 0)`;
    const rows = this.db
      .select({ id: i.id, customerId: i.customerId, number: i.number, dueOn: i.dueOn, amount: i.amount, paid })
      .from(i)
      .leftJoin(a, and(eq(a.invoiceId, i.id), lte(a.date, date)))
      .where(and(lte(i.issuedOn, date), customerId === undefined ? undefined : eq(i.customerId, customerId)))
      .groupBy(i.id)
      .orderBy(asc(i.dueOn), asc(i.id))
      .all();
    const open = rows.map(({ amount, paid, ...row }) => ({ ...row, outstanding: round(amount - paid) }));
    return groupBy(
      open.filter((row) => row.outstanding > 0),
      (row) => row.customerId,
    );
  }

  total(from: DateOnly, to: DateOnly): number {
    const i = invoices;
    const total = sql<number>`coalesce(sum(${i.amount}), 0)`;
    const row = this.db
      .select({ total })
      .from(i)
      .where(and(gte(i.issuedOn, from), lte(i.issuedOn, to)))
      .get();
    return round(row?.total ?? 0);
  }

  #restore(rows: readonly (typeof invoices.$inferSelect)[]): Invoice[] {
    return rows.map((row) => this.loaded(row.id, () => restoreInvoice(row)));
  }
}

export class SqliteCreditRepository extends Repository<Credit> implements CreditRepository {
  protected readonly mapping = creditMapping;

  get(id: number): Credit | undefined {
    return this.#restore(eq(credits.id, id))[0];
  }

  withBalance(customerId: number): Credit[] {
    return this.#restore(and(eq(credits.customerId, customerId), eq(credits.status, "Posted"))).filter((credit) => credit.unallocated > 0);
  }

  postedUpTo(customerId: number, date: DateOnly): Credit[] {
    return this.#restore(and(eq(credits.customerId, customerId), lte(credits.date, date)));
  }

  list(filter: CreditFilter): Paged<Credit> {
    const c = credits;
    const condition = allOf([
      filter.customerId === undefined ? undefined : eq(c.customerId, filter.customerId),
      filter.kind === undefined ? undefined : eq(c.kind, filter.kind),
      filter.status === undefined ? undefined : eq(c.status, filter.status),
      filter.from === undefined ? undefined : gte(c.date, filter.from),
      filter.to === undefined ? undefined : lte(c.date, filter.to),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const ids = this.db.select({ id: c.id }).from(c).where(condition).orderBy(desc(c.date), desc(c.id)).limit(size).offset(offset).all();
    const found = byId(
      this.#restore(
        inArray(
          c.id,
          ids.map((row) => row.id),
        ),
      ),
    );
    return paged(
      ids.flatMap((row) => found.get(row.id) ?? []),
      page,
      size,
      countRows(this.db, c, condition),
    );
  }

  onAccount(date: DateOnly, customerId?: number): Map<number, number> {
    const [c, a] = [credits, allocations];
    const used = this.db
      .select({ creditId: a.creditId, amount: sql<number>`sum(${a.amount})`.as("used") })
      .from(a)
      .where(lte(a.date, date))
      .groupBy(a.creditId)
      .as("used_credits");
    const left = sql<number>`sum(case when ${c.reversedOn} <= ${date} then 0 else ${c.amount} end - coalesce(${used.amount}, 0))`;
    const rows = this.db
      .select({ customerId: c.customerId, left })
      .from(c)
      .leftJoin(used, eq(used.creditId, c.id))
      .where(and(lte(c.date, date), customerId === undefined ? undefined : eq(c.customerId, customerId)))
      .groupBy(c.customerId)
      .all();
    return new Map(rows.map((row) => [row.customerId, round(row.left)]));
  }

  #restore(condition: SQL | undefined): Credit[] {
    const a = allocations;
    const rows = this.db.select().from(credits).where(condition).orderBy(asc(credits.date), asc(credits.id)).all();
    const ids = rows.map((row) => row.id);
    const allocated = groupBy(this.db.select().from(a).where(inArray(a.creditId, ids)).orderBy(asc(a.id)).all(), (row) => row.creditId);
    return rows.map((row) => this.loaded(row.id, () => restoreCredit(row, allocated.get(row.id) ?? [])));
  }
}

export class SqliteOrderRepository extends Repository<SalesOrder> implements OrderRepository {
  protected readonly mapping = orderMapping;

  get(id: number): SalesOrder | undefined {
    return this.#restore(this.db.select().from(salesOrders).where(eq(salesOrders.id, id)).all())[0];
  }

  count(): number {
    return countRows(this.db, salesOrders, undefined);
  }

  held(customerId: number): SalesOrder[] {
    const o = salesOrders;
    return this.#restore(
      this.db
        .select()
        .from(o)
        .where(and(eq(o.customerId, customerId), eq(o.status, "OnHold")))
        .orderBy(asc(o.id))
        .all(),
    );
  }

  openTotals(customerId?: number): Map<number, number> {
    const o = salesOrders;
    const rows = this.db
      .select({ customerId: o.customerId, total: sql<number>`sum(${o.amount})` })
      .from(o)
      .where(and(eq(o.status, "Open"), customerId === undefined ? undefined : eq(o.customerId, customerId)))
      .groupBy(o.customerId)
      .all();
    return new Map(rows.map((row) => [row.customerId, round(row.total)]));
  }

  list(filter: OrderFilter): Paged<SalesOrder> {
    const o = salesOrders;
    const condition = allOf([
      filter.customerId === undefined ? undefined : eq(o.customerId, filter.customerId),
      filter.status === undefined ? undefined : eq(o.status, filter.status),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(o).where(condition).orderBy(desc(o.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, o, condition));
  }

  #restore(rows: readonly (typeof salesOrders.$inferSelect)[]): SalesOrder[] {
    return rows.map((row) => this.loaded(row.id, () => restoreOrder(row)));
  }
}

export function createRepositories(context: RepositoryContext): Repositories {
  return {
    customers: new SqliteCustomerRepository(context),
    invoices: new SqliteInvoiceRepository(context),
    credits: new SqliteCreditRepository(context),
    orders: new SqliteOrderRepository(context),
    audit: new SqliteAuditRepository(context.db),
  };
}
