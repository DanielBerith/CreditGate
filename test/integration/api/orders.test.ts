import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { startApp, Today, type TestApp } from "../support/harness.js";

describe("orders", () => {
  let t: TestApp;
  let id: number;

  beforeEach(async () => {
    t = await startApp();
    id = await t.api.customer({ code: "CUST-A" });
  });

  afterEach(async () => {
    await t.close();
  });

  const reasons = (order: any) => order.holdReasons.map((reason: any) => reason.code);
  const change = (orderId: number, amount: number) => t.client.put(`/api/orders/${orderId}`, { amount });

  it("are open while the exposure stays within the limit", async () => {
    await t.api.invoice(id, 300);
    const response = await t.api.postOrder(id, 700);
    const order = created(response);
    expect(response.location).toBe(`/api/orders/${order.id}`);
    expect(order).toMatchObject({ number: "SO-000001", customerCode: "CUST-A", status: "Open", holdReasons: [], placedOn: Today });
    expect(await t.api.account(id)).toMatchObject({ unpaidInvoices: 300, openOrders: 700, exposure: 1_000, available: 0 });
    expect(await t.client.getOk(`/api/orders/${order.id}`)).toEqual(order);
    expect(t.events.events).toEqual([]);
  });

  it("are held over the limit and don't count until they are released", async () => {
    await t.api.order(id, 600);
    const held = await t.api.order(id, 400.01);
    expect([held.status, reasons(held)]).toEqual(["OnHold", ["OverLimit"]]);
    expect(t.events.received("OrderHeld")).toMatchObject([{ orderId: held.id, customerId: id, amount: 400.01, reasons: ["OverLimit"] }]);
    expect((await t.api.account(id)).openOrders).toBe(600);
    expect((await t.api.order(id, 400)).status).toBe("Open");
  });

  it("are held once the account is overdue for too long", async () => {
    await t.api.invoice(id, 10, "2026-01-31");
    expect((await t.api.order(id, 10)).status).toBe("Open");
    t.goToDay(1);
    expect(reasons(await t.api.order(id, 10))).toEqual(["AccountOverdue"]);
    await t.api.pay(id, 10);
    expect((await t.api.order(id, 10)).status).toBe("Open");
  });

  it("don't count money on account", async () => {
    await t.api.pay(id, 5_000);
    expect((await t.api.order(id, 1_001)).status).toBe("OnHold");
  });

  it("are released with a reason", async () => {
    const { id: orderId } = await t.api.order(id, 2_000);
    expect(Object.keys(problem(await t.api.step(orderId, "release", {}), 400).errors)).toEqual(["reason"]);
    const released = ok(await t.api.as("user2").step(orderId, "release", { reason: "Deposit agreed" }));
    expect(released).toMatchObject({ status: "Open", releaseReason: "Deposit agreed", releasedBy: "user2" });
    expect(reasons(released)).toEqual(["OverLimit"]);
    expect(t.events.received("HoldReleased")).toMatchObject([{ orderId, reason: "Deposit agreed", releasedBy: "user2" }]);
    expect((await t.api.account(id)).available).toBe(-1_000);
    expect(problem(await t.api.step(orderId, "release", { reason: "Again" }), 409).detail).toBe("Order cannot move from Open to Open.");
  });

  it("are checked again, the oldest first, after a payment", async () => {
    await t.api.invoice(id, 900);
    const first = await t.api.order(id, 600);
    const second = await t.api.order(id, 500);
    const third = await t.api.order(id, 300);
    await t.api.pay(id, 900);
    const recheck = await t.client.post(`/api/customers/${id}/recheck-orders`);
    expect(ok(recheck).map((order: any) => [order.id, order.status])).toEqual([
      [first.id, "Open"],
      [second.id, "OnHold"],
      [third.id, "Open"],
    ]);
    expect(t.events.received("HoldReleased")).toHaveLength(2);
    problem(await t.client.post("/api/customers/99999/recheck-orders"), 404);
  });

  it("are checked again for a higher amount", async () => {
    const order = await t.api.order(id, 800);
    expect(ok(await change(order.id, 1_000)).status).toBe("Open");
    expect(ok(await change(order.id, 1_000.5)).status).toBe("OnHold");
    expect(ok(await change(order.id, 900))).toMatchObject({ status: "Open", amount: 900 });
    ok(await change(order.id, 5_000));
    ok(await t.api.step(order.id, "release", { reason: "Agreed" }));
    expect(ok(await change(order.id, 4_000))).toMatchObject({ status: "Open", releaseReason: "Agreed" });
    ok(await t.api.step(order.id, "cancel"));
    expect(problem(await change(order.id, 10), 422).code).toBe("order_closed");
  });

  it("become an invoice", async () => {
    const order = await t.api.order(id, 400);
    const response = await t.api.step(order.id, "invoice");
    const invoice = created(response);
    expect(response.location).toBe(`/api/invoices/${invoice.id}`);
    expect(invoice).toMatchObject({ orderId: order.id, amount: 400, reference: order.number, dueOn: "2026-04-15" });
    expect(await t.api.account(id)).toMatchObject({ unpaidInvoices: 400, openOrders: 0, exposure: 400 });
    problem(await t.api.step(order.id, "invoice"), 409);
    problem(await t.api.step(order.id, "cancel"), 409);
  });

  it("can't be invoiced while on hold", async () => {
    const held = await t.api.order(id, 2_000);
    expect(problem(await t.api.step(held.id, "invoice"), 409).detail).toBe("Order cannot move from OnHold to Invoiced.");
    expect((await t.api.account(id)).unpaidInvoices).toBe(0);
  });

  it("can be checked before they are placed", async () => {
    await t.api.order(id, 700);
    const check = (amount: number) => t.client.getOk(`/api/customers/${id}/credit-check?amount=${amount}`);
    expect(await check(300)).toMatchObject({ amount: 300, account: { available: 300 }, reasons: [] });
    expect((await check(450)).reasons).toEqual([
      { code: "OverLimit", message: "The order takes the exposure 150.00 over the credit limit." },
    ]);
    expect(Object.keys(problem(await t.client.get(`/api/customers/${id}/credit-check`), 400).errors)).toEqual(["amount"]);
  });

  it("are filtered", async () => {
    const other = await t.api.customer();
    await t.api.order(id, 100);
    await t.api.order(id, 2_000);
    await t.api.order(other, 300);
    const amounts = async (query: string) => (await t.client.getOk(`/api/orders?${query}`)).items.map((o: any) => o.amount);
    expect(await amounts("")).toEqual([300, 2_000, 100]);
    expect(await amounts(`customerId=${id}&status=open`)).toEqual([100]);
    expect(await amounts("status=onhold")).toEqual([2_000]);
  });
});
