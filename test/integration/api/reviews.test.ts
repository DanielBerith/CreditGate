import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ok } from "../support/client.js";
import { startApp, Today, type TestApp } from "../support/harness.js";

describe("the daily review", () => {
  let t: TestApp;
  let id: number;

  beforeEach(async () => {
    t = await startApp();
    id = await t.api.customer({ code: "CUST-A", termsDays: 7 });
  });

  afterEach(async () => {
    await t.close();
  });

  const customer = () => t.client.getOk(`/api/customers/${id}`);

  it("finds an account that became overdue, once", async () => {
    await t.api.invoice(id, 100);
    t.goToDay(7);
    expect(await t.api.review()).toEqual({ date: "2026-03-23", customers: 1, overdue: 0, stages: [] });
    t.goToDay(8);
    expect((await t.api.review()).overdue).toBe(1);
    await t.api.review();
    expect(t.events.received("AccountOverdue")).toMatchObject([{ customerId: id, customerCode: "CUST-A", amount: 100, days: 1 }]);
    expect(await customer()).toMatchObject({ isOverdue: true, reminderStage: "None" });
  });

  it("moves the reminders along day by day", async () => {
    await t.api.invoice(id, 100);
    const changes: [number, string][] = [];
    for (let day = 0; day <= 60; day++) {
      t.goToDay(day);
      for (const stage of (await t.api.review()).stages) {
        changes.push([day, stage.to]);
      }
    }
    expect(changes).toEqual([
      [14, "First"],
      [28, "Second"],
      [42, "Final"],
    ]);
    expect(t.events.received("ReminderStageChanged")).toHaveLength(3);
  });

  it("gives an old debt every reminder, a week apart", async () => {
    await t.api.invoice(id, 100, "2025-06-01");
    const stages: string[] = [];
    for (const day of [0, 0, 6, 7, 14]) {
      t.goToDay(day);
      await t.api.review();
      stages.push((await customer()).reminderStage);
    }
    expect(stages).toEqual(["First", "First", "First", "Second", "Final"]);
  });

  it("has nothing to do once a payment cleared the account", async () => {
    await t.api.invoice(id, 100, "2026-01-01");
    await t.api.review();
    const payment = await t.api.pay(id, 100);
    expect(await customer()).toMatchObject({ isOverdue: false, reminderStage: "None", stageChangedOn: Today });
    expect(t.events.received("ReminderStageChanged").map((event: any) => event.to)).toEqual(["First", "None"]);
    expect((await t.api.review()).stages).toEqual([]);
    ok(await t.api.reverse(payment.id));
    expect((await customer()).isOverdue).toBe(true);
    expect(t.events.received("AccountOverdue")).toHaveLength(2);
  });

  it("keeps the stage while only part is paid", async () => {
    await t.api.invoice(id, 100, "2026-01-01");
    await t.api.review();
    await t.api.pay(id, 99);
    expect(await customer()).toMatchObject({ isOverdue: true, reminderStage: "First" });
  });
});
