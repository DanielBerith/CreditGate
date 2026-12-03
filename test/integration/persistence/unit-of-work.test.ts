import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConflictError } from "../../../src/application/common/errors.js";
import { found, type Repositories } from "../../../src/application/repositories.js";
import { Customer } from "../../../src/domain/customers/customer.js";
import { SalesOrder } from "../../../src/domain/orders/sales-order.js";
import { EventDispatcher } from "../../../src/infrastructure/events/event-dispatcher.js";
import { applyMigrations, openDatabase, type AppDatabase } from "../../../src/infrastructure/persistence/database.js";
import { createRepositories } from "../../../src/infrastructure/persistence/repositories.js";
import { SqliteUnitOfWork } from "../../../src/infrastructure/persistence/unit-of-work.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { EventRecorder } from "../support/client.js";
import { StartTime } from "../support/harness.js";

const details = { name: "Customer A", email: "customer1@example.com", creditLimit: 100, termsDays: 30, overdueDaysAllowed: 14 };

describe("the unit of work", () => {
  let database: AppDatabase;
  let uow: SqliteUnitOfWork<Repositories>;
  let recorder: EventRecorder;

  beforeEach(async () => {
    database = openDatabase(":memory:");
    applyMigrations(database);
    const events = new EventDispatcher();
    recorder = new EventRecorder();
    events.register("OrderHeld", recorder.handle);
    uow = new SqliteUnitOfWork<Repositories>(database, new ManualClock(StartTime), events, createRepositories);
    await uow.write("user1", (tx) => void tx.customers.add(Customer.create("CUST-A", details, tx.now)));
  });

  afterEach(() => {
    database.close();
  });

  const audits = () => uow.read((tx) => tx.audit.list({}).totalCount);

  function heldOrder(customerId: number): SalesOrder {
    const order = SalesOrder.place(1, customerId, 500, null, "user1", StartTime);
    order.hold([{ code: "OverLimit", message: "Too much" }], StartTime);
    return order;
  }

  it("undoes everything and publishes nothing when the work fails", async () => {
    const work = uow.write("user1", (tx) => {
      tx.customers.add(Customer.create("CUST-B", details, tx.now));
      tx.orders.add(heldOrder(1));
      tx.save();
      throw new Error("Stopped halfway.");
    });
    await expect(work).rejects.toThrow("Stopped halfway.");
    expect(uow.read((tx) => tx.customers.codeTaken("CUST-B"))).toBe(false);
    expect([audits(), recorder.events]).toEqual([1, []]);
  });

  it("refuses a record that points nowhere", async () => {
    await expect(uow.write("user1", (tx) => void tx.orders.add(heldOrder(99)))).rejects.toThrow();
    expect([uow.read((tx) => tx.orders.count()), recorder.events]).toEqual([0, []]);
  });

  it("publishes events once the work is saved, with the new id", async () => {
    await uow.write("user1", (tx) => {
      tx.orders.add(heldOrder(1));
      tx.save();
      expect(recorder.events).toEqual([]);
    });
    expect(recorder.received("OrderHeld")).toMatchObject([{ orderId: 1, orderNumber: "SO-000001" }]);
  });

  it("refuses to save over a newer version", async () => {
    const work = uow.write("user1", (tx) => {
      const customer = found(tx.customers.get(1), "Customer", 1);
      database.db.run(sql`update customers set version = version + 1 where id = 1`);
      customer.update({ ...details, name: "Customer AA" });
    });
    await expect(work).rejects.toThrow(ConflictError);
    expect(uow.read((tx) => tx.customers.get(1)?.state.name)).toBe("Customer A");
  });

  it("reports a duplicate key as a conflict", async () => {
    const work = uow.write("user1", (tx) => void tx.customers.add(Customer.create("CUST-A", details, tx.now)));
    await expect(work).rejects.toThrow("A record with the same key already exists.");
  });

  it("writes nothing for a record that did not change", async () => {
    await uow.write("user1", (tx) => found(tx.customers.get(1), "Customer", 1).update(details));
    expect([audits(), uow.read((tx) => tx.customers.get(1)?.version)]).toEqual([1, 1]);
  });

  it("gives one instance per record in a transaction", () => {
    uow.read((tx) => expect(tx.customers.get(1)).toBe(tx.customers.list({}).items[0]));
  });
});
