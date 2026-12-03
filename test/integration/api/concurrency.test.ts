import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApp, type TestApp } from "../support/harness.js";

describe("requests at the same moment", () => {
  let t: TestApp;
  let id: number;

  beforeEach(async () => {
    t = await startApp();
    id = await t.api.customer();
  });

  afterEach(async () => {
    await t.close();
  });

  it("can't take the open orders over the limit", async () => {
    const orders = await Promise.all(Array.from({ length: 5 }, () => t.api.order(id, 300)));
    expect(orders.filter((order) => order.status === "Open")).toHaveLength(3);
    expect(new Set(orders.map((order) => order.number)).size).toBe(5);
    expect((await t.api.account(id)).openOrders).toBe(900);
  });

  it("never pay an invoice twice", async () => {
    const invoice = await t.api.invoice(id, 100);
    const payments = await Promise.all([t.api.pay(id, 70), t.api.pay(id, 70), t.api.pay(id, 70)]);
    expect(payments.map((payment) => payment.unallocated).sort((a, b) => a - b)).toEqual([0, 40, 70]);
    expect([(await t.api.getInvoice(invoice.id)).outstanding, (await t.api.account(id)).onAccount]).toEqual([0, 110]);
  });

  it("invoice an order once and reverse a payment once", async () => {
    const order = await t.api.order(id, 100);
    const invoices = await Promise.all(Array.from({ length: 3 }, () => t.api.step(order.id, "invoice")));
    expect(invoices.map((response) => response.status).sort()).toEqual([201, 409, 409]);
    const payment = await t.api.pay(id, 100);
    const reversals = await Promise.all(Array.from({ length: 3 }, () => t.api.reverse(payment.id)));
    expect(reversals.map((response) => response.status).sort()).toEqual([200, 409, 409]);
    expect((await t.api.account(id)).unpaidInvoices).toBe(100);
  });
});
