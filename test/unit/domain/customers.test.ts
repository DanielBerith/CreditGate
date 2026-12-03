import { describe, expect, it } from "vitest";
import { accountOn } from "../../../src/domain/customers/account.js";
import { Customer } from "../../../src/domain/customers/customer.js";
import { nextStage, type ReminderStage } from "../../../src/domain/customers/reminders.js";
import { brokenRule, customer, Details, Now, on, Today } from "../support/test-data.js";

const overdue = (days: number, amount = 500) => ({ days, amount: days === 0 ? 0 : amount });

describe("a customer", () => {
  it("starts active and without reminders", () => {
    const created = Customer.create(" cust-a ", Details, Now);
    expect(created.state).toMatchObject({ code: "CUST-A", ...Details, isActive: true, isOverdue: false, reminderStage: "None" });
  });

  it.each([
    [{ name: " " }, "required"],
    [{ creditLimit: -1 }, "out_of_range"],
    [{ termsDays: 366 }, "out_of_range"],
    [{ overdueDaysAllowed: -1 }, "out_of_range"],
  ])("refuses %j", (overrides, code) => {
    expect(brokenRule(() => customer(overrides))).toBe(code);
  });

  it("takes no orders while inactive", () => {
    const c = customer();
    c.ensureActive();
    c.setActive(false);
    expect(brokenRule(() => c.ensureActive())).toBe("customer_inactive");
    expect(() => c.setActive(false)).toThrow();
  });

  it("reports once that the account became overdue", () => {
    const c = customer();
    c.review(overdue(0), Now);
    expect(c.dequeueEvents()).toEqual([]);
    c.review(overdue(3), Now);
    c.review(overdue(4), Now);
    expect(c.dequeueEvents()).toEqual([
      { type: "AccountOverdue", occurredAt: Now, customerId: 7, customerCode: "CUST-A", amount: 500, days: 3 },
    ]);
    c.review(overdue(0), Now);
    c.review(overdue(1), Now);
    expect(c.dequeueEvents()).toMatchObject([{ type: "AccountOverdue", days: 1 }]);
  });

  it("moves through the reminders and starts over once everything overdue is paid", () => {
    const c = customer();
    const stages: string[] = [];
    for (const [date, days] of [
      ["2026-03-01", 7],
      ["2026-03-02", 8],
      ["2026-03-15", 21],
      ["2026-03-29", 35],
      ["2026-04-20", 57],
    ] as const) {
      c.remind(overdue(days), on(date));
      stages.push(c.state.reminderStage);
    }
    expect(stages).toEqual(["First", "First", "Second", "Final", "Final"]);
    expect(c.dequeueEvents().map((event: any) => [event.type, event.from, event.to])).toEqual([
      ["ReminderStageChanged", "None", "First"],
      ["ReminderStageChanged", "First", "Second"],
      ["ReminderStageChanged", "Second", "Final"],
    ]);
    c.review(overdue(0), on("2026-04-21"));
    expect(c.state).toMatchObject({ reminderStage: "None", stageChangedOn: "2026-04-21" });
    expect(c.dequeueEvents()).toMatchObject([{ from: "Final", to: "None" }]);
  });
});

describe("the next reminder stage", () => {
  it.each<[ReminderStage, string | null, number, ReminderStage]>([
    ["None", null, 0, "None"],
    ["None", null, 6, "None"],
    ["None", null, 7, "First"],
    ["None", null, 90, "First"],
    ["None", "2026-03-15", 7, "First"],
    ["First", "2026-03-10", 40, "First"],
    ["First", "2026-03-09", 40, "Second"],
    ["First", "2026-03-01", 20, "First"],
    ["Second", "2026-03-09", 34, "Second"],
    ["Second", "2026-03-09", 35, "Final"],
    ["Final", "2026-01-01", 200, "Final"],
    ["Final", "2026-01-01", 0, "None"],
  ])("after %s since %s with %d days overdue is %s", (stage, changedOn, days, expected) => {
    expect(nextStage(stage, changedOn, days, Today)).toBe(expected);
  });
});

describe("an account", () => {
  const open = (id: number, dueOn: string, outstanding: number) => ({ id, customerId: 7, number: `INV-${id}`, dueOn, outstanding });

  it("adds unpaid invoices and open orders up to the exposure", () => {
    const invoices = [open(1, "2026-03-01", 1_200.1), open(2, "2026-03-11", 300.2), open(3, "2026-04-01", 500)];
    expect(accountOn({ creditLimit: 5_000, invoices, openOrders: 750.5, onAccount: 80 }, Today)).toEqual({
      creditLimit: 5_000,
      unpaidInvoices: 2_000.3,
      openOrders: 750.5,
      exposure: 2_750.8,
      onAccount: 80,
      available: 2_249.2,
      overdue: { amount: 1_500.3, days: 15 },
    });
  });

  it("can be over its limit", () => {
    const account = accountOn({ creditLimit: 100, invoices: [open(1, Today, 150)], openOrders: 0, onAccount: 0 }, Today);
    expect([account.available, account.overdue]).toEqual([-50, { amount: 0, days: 0 }]);
  });
});
