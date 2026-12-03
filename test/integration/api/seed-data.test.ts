import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReminderStages } from "../../../src/domain/customers/reminders.js";
import { OrderStatuses } from "../../../src/domain/orders/sales-order.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("the sample data", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({ seed: true });
  });

  afterAll(async () => {
    await t.close();
  });

  const items = async (url: string): Promise<any[]> => (await t.client.getOk(`${url}pageSize=100`)).items;

  it("has an order in every status, and one released by a new check", async () => {
    const orders = await items("/api/orders?");
    expect([...new Set(orders.map((order) => order.status))].sort()).toEqual([...OrderStatuses].sort());
    expect(orders.map((order) => order.releaseReason)).toContain("Passed a new credit check");
  });

  it("has debt of every age and reminders of several stages", async () => {
    const { totals } = await t.client.getOk("/api/aged-debt");
    expect(Object.values(totals).every((amount) => Number(amount) > 0)).toBe(true);
    const stages = new Set((await items("/api/customers?")).map((customer) => customer.reminderStage));
    expect([...stages].sort()).toEqual(ReminderStages.filter((stage) => stage !== "First").sort());
  });

  it("has a credit note, a reversed payment and money on account", async () => {
    expect((await items("/api/credits?kind=CreditNote&")).length).toBe(1);
    expect((await items("/api/credits?status=Reversed&")).length).toBe(1);
    expect((await t.client.getOk("/api/summary")).onAccount).toBeGreaterThan(0);
  });

  it("is added only once", async () => {
    expect(await seedSampleData(t.app.servicesAt, t.clock)).toBe(false);
  });

  it.each(["2026-01-01T00:00:00Z", "2028-02-29T23:59:00Z", "2027-12-31T06:00:00Z"])("loads on %s", async (now) => {
    const other = await startApp({ seed: true, now });
    expect((await other.client.getOk("/api/customers")).totalCount).toBe(6);
    expect((await other.client.getOk("/api/orders?status=OnHold")).totalCount).toBe(1);
    await other.close();
  });
});
