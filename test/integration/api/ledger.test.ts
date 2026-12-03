import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { startApp, Today, type TestApp } from "../support/harness.js";

describe("invoices, payments and credit notes", () => {
  let t: TestApp;
  let id: number;

  beforeEach(async () => {
    t = await startApp();
    id = await t.api.customer();
  });

  afterEach(async () => {
    await t.close();
  });

  it("invoice on the terms of the customer", async () => {
    const response = await t.client.post("/api/invoices", { customerId: id, amount: 250.75, reference: " Job 1001 " });
    const invoice = created(response);
    expect(response.location).toBe(`/api/invoices/${invoice.id}`);
    expect(invoice).toMatchObject({
      number: "INV-000001",
      issuedOn: Today,
      dueOn: "2026-04-15",
      outstanding: 250.75,
      reference: "Job 1001",
    });
    expect(await t.api.getInvoice(invoice.id)).toEqual(invoice);
    expect((await t.api.account(id)).exposure).toBe(250.75);
  });

  it("pay the oldest invoice first", async () => {
    const newer = await t.api.invoice(id, 100, "2026-03-01");
    const older = await t.api.invoice(id, 80, "2026-02-01");
    const payment = await t.api.pay(id, 120);
    expect(payment).toMatchObject({ kind: "Payment", status: "Posted", unallocated: 0, postedBy: "user1" });
    expect(payment.invoices).toEqual([
      { invoiceId: older.id, invoiceNumber: older.number, amount: 80 },
      { invoiceId: newer.id, invoiceNumber: newer.number, amount: 40 },
    ]);
    expect([(await t.api.getInvoice(older.id)).outstanding, (await t.api.getInvoice(newer.id)).outstanding]).toEqual([0, 60]);
  });

  it("keep what is left on account for the next invoice", async () => {
    const payment = await t.api.pay(id, 150);
    expect(await t.api.account(id)).toMatchObject({ onAccount: 150, exposure: 0, available: 1_000 });
    expect(await t.api.invoice(id, 100)).toMatchObject({ outstanding: 0, lastPaidOn: Today });
    expect((await t.client.getOk(`/api/credits/${payment.id}`)).unallocated).toBe(50);
    expect(await t.api.invoice(id, 70)).toMatchObject({ outstanding: 20, paid: 50 });
    expect((await t.api.account(id)).onAccount).toBe(0);
  });

  it("pay the invoice of a credit note before the oldest", async () => {
    const older = await t.api.invoice(id, 100, "2026-02-01");
    const newer = await t.api.invoice(id, 60, "2026-03-01");
    expect(created(await t.api.postNote(id, 90, newer.id)).invoices.map((i: any) => [i.invoiceId, i.amount])).toEqual([
      [newer.id, 60],
      [older.id, 30],
    ]);
    expect(created(await t.api.postNote(id, 10, newer.id)).invoices).toMatchObject([{ invoiceId: older.id, amount: 10 }]);
    const other = await t.api.customer();
    expect(problem(await t.api.postNote(other, 10, older.id), 422).code).toBe("other_customer");
    problem(await t.api.postNote(id, 10, 99_999), 404);
  });

  it("open the invoices of a reversed payment again", async () => {
    const invoice = await t.api.invoice(id, 100, "2026-02-01");
    const payment = await t.api.pay(id, 100);
    expect(ok(await t.api.as("user2").reverse(payment.id))).toMatchObject({
      status: "Reversed",
      reversedOn: Today,
      reversalReason: "The cheque bounced",
      invoices: [],
      unallocated: 0,
    });
    expect(await t.api.getInvoice(invoice.id)).toMatchObject({ outstanding: 100, daysOverdue: 13, lastPaidOn: null });
    problem(await t.api.reverse(payment.id), 409);
    expect(Object.keys(problem(await t.api.reverse(payment.id, ""), 400).errors)).toEqual(["reason"]);
  });

  it("use other credit for an invoice that opens again", async () => {
    const invoice = await t.api.invoice(id, 100);
    const bounced = await t.api.pay(id, 100);
    const second = await t.api.pay(id, 130);
    ok(await t.api.reverse(bounced.id));
    expect((await t.client.getOk(`/api/credits/${second.id}`)).invoices).toMatchObject([{ invoiceId: invoice.id, amount: 100 }]);
    expect((await t.api.account(id)).onAccount).toBe(30);
  });

  it("refuse dates to come and amounts without value", async () => {
    const payment = { customerId: id, amount: 10, date: "2026-03-17", reference: "Bank" };
    expect(problem(await t.client.post("/api/payments", payment), 422).code).toBe("date_in_future");
    const invoice = { customerId: id, amount: 10, issuedOn: "2026-03-17" };
    expect(problem(await t.client.post("/api/invoices", invoice), 422).code).toBe("date_in_future");
    expect(Object.keys(problem(await t.client.post("/api/payments", { customerId: id, amount: 0 }), 400).errors)).toEqual([
      "amount",
      "reference",
    ]);
    problem(await t.client.post("/api/payments", { ...payment, customerId: 99_999 }), 404);
  });

  it("are filtered", async () => {
    const other = await t.api.customer();
    await t.api.invoice(id, 100, "2026-02-01");
    await t.api.invoice(id, 50, "2026-03-01");
    await t.api.invoice(other, 30);
    await t.api.pay(other, 30);
    created(await t.api.postNote(id, 10));
    ok(await t.api.reverse((await t.api.pay(id, 5, "2026-03-02")).id));
    const amounts = async (url: string) => (await t.client.getOk(url)).items.map((row: any) => row.amount);
    expect(await amounts("/api/invoices")).toEqual([30, 50, 100]);
    expect(await amounts(`/api/invoices?customerId=${id}`)).toEqual([50, 100]);
    expect(await amounts("/api/invoices?isPaid=true")).toEqual([30]);
    expect(await amounts("/api/invoices?isPaid=false")).toEqual([50, 100]);
    expect(await amounts("/api/invoices?isOverdue=true")).toEqual([100]);
    expect(await amounts("/api/invoices?from=2026-02-02&to=2026-03-15")).toEqual([50]);
    expect(await amounts("/api/credits?kind=creditnote")).toEqual([10]);
    expect(await amounts("/api/credits?status=reversed")).toEqual([5]);
    expect(await amounts(`/api/credits?customerId=${other}`)).toEqual([30]);
    expect(await amounts("/api/credits?from=2026-03-02&to=2026-03-02")).toEqual([5]);
  });

  it("add up in a summary", async () => {
    await t.api.invoice(id, 600, "2026-02-01");
    await t.api.invoice(id, 300, "2025-12-01");
    await t.api.pay(id, 300);
    await t.api.pay(await t.api.customer(), 25);
    expect(await t.client.getOk("/api/summary")).toEqual({
      asOf: Today,
      unpaid: 600,
      overdue: 600,
      onAccount: 25,
      daysSalesOutstanding: 90,
    });
    expect((await t.client.getOk("/api/summary?days=180")).daysSalesOutstanding).toBe(120);
    t.goToDay(365);
    expect((await t.client.getOk("/api/summary")).daysSalesOutstanding).toBeNull();
  });
});
