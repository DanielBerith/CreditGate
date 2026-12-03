import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const auditEntries = sqliteTable(
  "audit_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    changes: text("changes").notNull(),
    actor: text("actor").notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (t) => [index("ix_audit_entries_entity").on(t.entityType, t.entityId), index("ix_audit_entries_occurred_at").on(t.occurredAt)],
);

export const customers = sqliteTable(
  "customers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    creditLimit: real("credit_limit").notNull(),
    termsDays: integer("terms_days").notNull(),
    overdueDaysAllowed: integer("overdue_days_allowed").notNull(),
    isOverdue: integer("is_overdue", { mode: "boolean" }).notNull(),
    reminderStage: text("reminder_stage").notNull(),
    stageChangedOn: text("stage_changed_on"),
    isActive: integer("is_active", { mode: "boolean" }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("ux_customers_code").on(t.code)],
);

export const salesOrders = sqliteTable(
  "sales_orders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    number: text("number").notNull(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    amount: real("amount").notNull(),
    reference: text("reference"),
    status: text("status").notNull(),
    holdReasons: text("hold_reasons").notNull(),
    releaseReason: text("release_reason"),
    releasedBy: text("released_by"),
    placedOn: text("placed_on").notNull(),
    placedBy: text("placed_by").notNull(),
  },
  (t) => [uniqueIndex("ux_sales_orders_number").on(t.number), index("ix_sales_orders_customer_status").on(t.customerId, t.status)],
);

export const invoices = sqliteTable(
  "invoices",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    number: text("number").notNull(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    orderId: integer("order_id").references(() => salesOrders.id),
    issuedOn: text("issued_on").notNull(),
    dueOn: text("due_on").notNull(),
    amount: real("amount").notNull(),
    paid: real("paid").notNull(),
    lastPaidOn: text("last_paid_on"),
    reopenedOn: text("reopened_on"),
    reference: text("reference"),
  },
  (t) => [uniqueIndex("ux_invoices_number").on(t.number), index("ix_invoices_customer_issued").on(t.customerId, t.issuedOn)],
);

export const credits = sqliteTable(
  "credits",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    kind: text("kind").notNull(),
    date: text("date").notNull(),
    amount: real("amount").notNull(),
    reference: text("reference").notNull(),
    status: text("status").notNull(),
    reversedOn: text("reversed_on"),
    reversalReason: text("reversal_reason"),
    postedBy: text("posted_by").notNull(),
  },
  (t) => [index("ix_credits_customer_date").on(t.customerId, t.date)],
);

export const allocations = sqliteTable(
  "allocations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    creditId: integer("credit_id")
      .notNull()
      .references(() => credits.id),
    invoiceId: integer("invoice_id")
      .notNull()
      .references(() => invoices.id),
    amount: real("amount").notNull(),
    date: text("date").notNull(),
  },
  (t) => [index("ix_allocations_credit").on(t.creditId), index("ix_allocations_invoice_date").on(t.invoiceId, t.date)],
);
