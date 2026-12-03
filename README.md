# CreditGate

Credit control. It keeps what every customer owes, holds orders that would take them over their credit limit or that come
while they are overdue, and moves the reminders along.

Backend only: a TypeScript HTTP API on Node.js with Fastify, Drizzle ORM and SQLite
(better-sqlite3), split into domain, application, infrastructure and api layers, with Vitest
unit and integration tests.

## When an order is held

| Figure | Calculation |
| --- | --- |
| Exposure | Unpaid invoices + open orders. Orders on hold and money on account don't count |
| Over the limit | Exposure + the new order is more than the credit limit |
| Overdue for too long | The oldest unpaid invoice is more days overdue than the customer is allowed, 14 by default |

| Reminder | Days overdue |
| --- | --- |
| First | 7 |
| Second | 21 |
| Final | 35 |

An account moves one reminder at a time, with at least 7 days in between, and back to none once nothing is overdue.

## What is built

- **Customers** with a credit limit, payment terms and the days they may be overdue.
- **Invoices, payments and credit notes.** Credit pays the invoice that was due first, and what is left waits on account
  for the next one. A credit note can name the invoice to pay first. Reversing a payment opens its invoices again.
- **Orders** with the statuses `Open`, `OnHold`, `Invoiced` and `Cancelled`. Any other change is rejected with
  `409 Conflict`.
  - A hold is released with a reason, or by a new check after a payment.
  - A higher amount is checked again.
  - `GET /api/customers/{id}/credit-check` tells whether an order would be held without placing it.
- **Aged debt** in the buckets current, 1–30, 31–60, 61–90 and over 90 days, for today or any day before.
- **Statement per customer** with the running balance.
- **Daily job** that finds accounts that became overdue and changes the reminder stages, at start-up and then at a set
  time.
- **Reports**: use of the credit limits, how fast a customer pays, and days sales outstanding.
- **Concurrency**: every write runs in one SQLite transaction that takes the write lock before it reads, so orders at the
  same moment can't go over the limit together. Saving a stale copy returns `409 Conflict`.
- **Audit trail**: every insert, update and delete is written to an audit table in the same transaction, with the
  changed values, the time and the actor from the `X-Actor` header. Entity types are the class names, such as
  `Customer`, `Invoice`, `Credit`, `Allocation` and `SalesOrder`.
- **Domain events**, published after the transaction commits to any handler registered on the event dispatcher:
  - `OrderHeld`, with the reasons;
  - `HoldReleased`, with the reason and who did it;
  - `AccountOverdue`, once when the account gets overdue;
  - `ReminderStageChanged`.

  The server only logs them; they are the hook for the features below.
- **Lists**: every list endpoint supports filters plus `page` and `pageSize` (max 100).
- **Seed data**: five months of invoices and payments for six customers: some pay on time, some late and some stopped paying. There
  is an order in every status and debt of every age.

## Not built yet

These are deliberately left for later. The domain events above and the design leave room for them:

- Interest on overdue amounts
- Payment plans
- Credit scoring
- Disputes
- Sending the reminders

Authentication is also outside the current scope: the `X-Actor` header only labels audit entries and records.

## Requirements

- Node.js 22 or later, with npm

## Build, run and test

From the repository root:

```bash
npm install
npm run build
npm test
npm start
```

`npm test` runs the unit and integration tests; `npm run test:unit` and `npm run test:integration` run one
group, and `npm run typecheck` checks the types of the source and the tests. `npm run dev` starts the API
from the TypeScript sources without a build.

The API listens on `http://localhost:5095`. On start-up it applies the migrations in `drizzle/` to a SQLite
file named `creditgate.db` in the current folder, then loads the seed data if the database is empty. Delete
the file to start over.

Settings are read from environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `5095` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `DATABASE_PATH` | `creditgate.db` | SQLite database file |
| `SEED_SAMPLE_DATA` | `true` | Load sample data into an empty database |
| `DAILY_JOB_ENABLED` | `true` | Review the accounts every day |
| `DAILY_JOB_TIME` | `03:00` | When to review them, in UTC |
| `LOG_LEVEL` | `info` | Log level (`fatal`, `error`, `warn`, `info`, `debug`) |

To add a migration after changing `src/infrastructure/persistence/schema.ts`:

```bash
npm run db:generate
```

## Example requests

The ids refer to the seed data in a new database: order 5 is on hold because customer 5 is overdue, and customer 4 has two
unpaid invoices.

```bash
# What is on hold, and why
curl "http://localhost:5095/api/orders?status=OnHold"
curl http://localhost:5095/api/customers/5

# Release it, and invoice it
curl -X POST http://localhost:5095/api/orders/5/release -H "X-Actor: user2" -H "Content-Type: application/json" \
     -d '{"reason":"Payment promised for Friday"}'
curl -X POST http://localhost:5095/api/orders/5/invoice -H "X-Actor: user1"

# Would this order be held?
curl "http://localhost:5095/api/customers/4/credit-check?amount=500"

# Receive a payment, then place the order
curl -X POST http://localhost:5095/api/payments -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"customerId":4,"amount":6200,"reference":"Bank 1001"}'
curl -X POST http://localhost:5095/api/orders -H "X-Actor: user1" -H "Content-Type: application/json" \
     -d '{"customerId":4,"amount":500,"reference":"Job 2001"}'

# What customers owe, and the account of one of them
curl http://localhost:5095/api/aged-debt
curl http://localhost:5095/api/customers/4/statement
curl http://localhost:5095/api/customers/3/payment-record
curl http://localhost:5095/api/exposure

# What happened to the order
curl "http://localhost:5095/api/audit?entityType=SalesOrder&entityId=5"
```

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/customers` | List (`search`, `isActive`, `isOverdue`, `reminderStage`, paging) |
| GET | `/api/customers/{id}` | One customer with the account |
| GET | `/api/customers/{id}/statement` | Invoices and credits with the balance (`from`, `to`) |
| GET | `/api/customers/{id}/payment-record` | How fast the invoices were paid (`from`, `to`) |
| GET | `/api/customers/{id}/credit-check` | Whether an order would be held (`amount`) |
| POST | `/api/customers` | Create (`code`, `name`, `email`, `creditLimit`, optional `termsDays`, `overdueDaysAllowed`) |
| PUT | `/api/customers/{id}` | Change everything but the code |
| POST | `/api/customers/{id}/activate`, `/deactivate` | Change the active flag |
| POST | `/api/customers/{id}/recheck-orders` | Check the held orders again |
| GET | `/api/orders` | List (`customerId`, `status`, paging) |
| GET | `/api/orders/{id}` | One order |
| POST | `/api/orders` | Place (`customerId`, `amount`, optional `reference`) |
| PUT | `/api/orders/{id}` | Change the `amount` |
| POST | `/api/orders/{id}/release` | Release a hold (`reason`) |
| POST | `/api/orders/{id}/cancel`, `/invoice` | Cancel or invoice it |
| GET | `/api/invoices` | List (`customerId`, `isPaid`, `isOverdue`, `from`, `to`, paging) |
| GET | `/api/invoices/{id}` | One invoice |
| POST | `/api/invoices` | Issue (`customerId`, `amount`, optional `issuedOn`, `reference`) |
| GET | `/api/credits` | List payments and credit notes (`customerId`, `kind`, `status`, `from`, `to`, paging) |
| GET | `/api/credits/{id}` | One of them, with what it paid |
| POST | `/api/payments` | Receive (`customerId`, `amount`, `reference`, optional `date`) |
| POST | `/api/credit-notes` | Issue (`customerId`, `amount`, `reference`, optional `date`, `invoiceId`) |
| POST | `/api/credits/{id}/reverse` | Take it back (`reason`) |
| GET | `/api/aged-debt` | Debt per customer and age (`asOf`, paging) |
| GET | `/api/exposure` | Use of the credit limits (`minUsed`, paging) |
| GET | `/api/summary` | Unpaid, overdue and days sales outstanding (`days`) |
| POST | `/api/reviews` | Run the daily review now |
| GET | `/api/audit` | Audit entries (`entityType`, `entityId`, `action`, `actor`, `from`, `to`, paging) |

Errors use problem details:

- `400` for invalid input, with field errors, and for unreadable bodies or query values.
- `404` for unknown records.
- `409` for invalid status changes, with a `code`, and for duplicates and stale updates.
- `422` for broken business rules, with a `code` such as `customer_inactive`, `order_closed`
  or `date_in_future`.

## Project layout

```
src/
  domain/          Invoices, allocation, aged debt, reminders, orders
  application/     Use cases, request validation, paging, DTOs, repository ports
  infrastructure/  Drizzle schema and repositories, change tracking with audit, events, daily job, seed data
  api/             Fastify routes, error mapping, settings, server start-up
drizzle/           Generated SQL migrations
test/
  unit/            Domain and validation rules, no database
  integration/     The HTTP API against an in-memory SQLite database, including concurrent requests
```

The calculations live in plain functions and classes without database access. Routes only read the request
and call an application service. Times come from a `Clock`, so tests use a manual clock.

## License

Released under the MIT License. See [LICENSE](LICENSE).
