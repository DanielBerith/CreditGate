import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "../../../src/domain/common/dates.js";
import { created, ok, problem } from "../support/client.js";
import { startApp, Today, type TestApp } from "../support/harness.js";

describe("reports", () => {
  let t: TestApp;
  let id: number;

  beforeEach(async () => {
    t = await startApp();
    id = await t.api.customer({ code: "CUST-A" });
  });

  afterEach(async () => {
    await t.close();
  });

  const agedOn = (date: string) => t.client.getOk(`/api/aged-debt?asOf=${date}`);

  it("age the debt of every customer, the largest first", async () => {
    const other = await t.api.customer({ code: "CUST-B" });
    await t.api.customer({ code: "CUST-C" });
    await t.api.invoice(id, 100, "2026-03-01");
    await t.api.invoice(id, 50, "2026-01-10");
    await t.api.invoice(other, 400, "2025-11-01");
    const report = await t.client.getOk("/api/aged-debt");
    expect(report.asOf).toBe(Today);
    expect(report.totals).toEqual({ current: 100, days1To30: 0, days31To60: 50, days61To90: 0, over90: 400, total: 550 });
    expect(report.customers.items.map((row: any) => [row.customerCode, row.total])).toEqual([
      ["CUST-B", 400],
      ["CUST-A", 150],
    ]);
  });

  it("look back at an earlier date", async () => {
    await t.api.invoice(id, 100, "2026-01-10");
    await t.api.pay(id, 60, "2026-02-20");
    expect((await agedOn("2026-01-09")).customers.items).toEqual([]);
    expect((await agedOn("2026-02-19")).totals).toMatchObject({ days1To30: 100, total: 100 });
    expect((await agedOn("2026-02-20")).totals).toMatchObject({ days1To30: 40, total: 40 });
  });

  it("agree with the statement on every day, whatever happened since", async () => {
    await t.api.invoice(id, 100, "2026-02-01");
    const bounced = await t.api.pay(id, 100, "2026-02-03");
    await t.api.pay(id, 130, "2026-02-05");
    t.goToDay(2);
    ok(await t.api.reverse(bounced.id));
    await t.api.invoice(id, 90, "2026-02-04");
    t.goToDay(4);
    created(await t.api.postNote(id, 20));
    for (let date = "2026-01-31"; date <= "2026-03-20"; date = addDays(date, 1)) {
      const { customers } = await agedOn(date);
      const { total = 0, onAccount = 0 } = customers.items[0] ?? {};
      const statement = await t.client.getOk(`/api/customers/${id}/statement?from=${date}&to=${date}`);
      expect([date, Math.round(100 * (total - onAccount)) / 100]).toEqual([date, statement.closing]);
    }
  });

  it("give a statement with the age of what is still open", async () => {
    await t.api.invoice(id, 100, "2026-01-10");
    await t.api.invoice(id, 40, "2026-03-02");
    await t.api.pay(id, 30, "2026-03-05");
    const statement = await t.client.getOk(`/api/customers/${id}/statement?from=2026-03-01&to=2026-03-31`);
    expect(statement).toMatchObject({ customerCode: "CUST-A", opening: 100, invoiced: 40, credited: 30, closing: 110 });
    expect(statement.lines.map((line: any) => [line.date, line.type, line.balance])).toEqual([
      ["2026-03-02", "Invoice", 140],
      ["2026-03-05", "Payment", 110],
    ]);
    expect(statement.aged).toMatchObject({ current: 40, days31To60: 70, total: 110 });
    expect(await t.client.getOk(`/api/customers/${id}/statement`)).toMatchObject({ from: "2025-03-17", to: Today, opening: 0 });
  });

  it("show how fast a customer pays", async () => {
    await t.api.invoice(id, 100, "2026-01-01");
    await t.api.invoice(id, 100, "2026-01-11");
    await t.api.invoice(id, 100, "2026-03-01");
    await t.api.pay(id, 100, "2026-01-21");
    await t.api.pay(id, 110, "2026-02-20");
    const record = await t.client.getOk(`/api/customers/${id}/payment-record`);
    expect(record).toMatchObject({ customerCode: "CUST-A", invoices: 2, late: 1, averageDaysToPay: 30, averageDaysLate: 10 });
    expect(await t.client.getOk(`/api/customers/${id}/payment-record?to=2026-01-31`)).toMatchObject({ invoices: 1, late: 0 });
  });

  it("show who uses most of the credit limit", async () => {
    const other = await t.api.customer({ code: "CUST-B", creditLimit: 0 });
    await t.api.customer({ code: "CUST-C" });
    await t.api.invoice(id, 300);
    await t.api.order(id, 150);
    await t.api.invoice(other, 5);
    const used = async (query: string) =>
      (await t.client.getOk(`/api/exposure${query}`)).items.map((row: any) => [row.customerCode, row.exposure, row.used]);
    expect(await used("")).toEqual([
      ["CUST-B", 5, 1_000],
      ["CUST-A", 450, 45],
      ["CUST-C", 0, 0],
    ]);
    expect(await used("?minUsed=46")).toHaveLength(1);
    problem(await t.client.get("/api/exposure?minUsed=-1"), 400);
  });
});
