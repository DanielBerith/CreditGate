import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fieldErrors, ok, problem } from "../support/client.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("the audit trail", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  async function audit(query: string): Promise<any[]> {
    return (await t.client.getOk(`/api/audit?${query}&pageSize=100`)).items;
  }

  it("records who held, released and invoiced an order", async () => {
    const id = await t.api.customer();
    const order = await t.api.order(id, 2_000);
    ok(await t.api.as("user2").step(order.id, "release", { reason: "Deposit agreed" }));
    ok(await t.api.as("user3").step(order.id, "invoice"), 201);
    const entries = await audit(`entityType=SalesOrder&entityId=${order.id}`);
    expect(entries.map((e) => [e.summary, e.actor])).toEqual([
      ["Status changed from Open to Invoiced", "user3"],
      ["Status changed from OnHold to Open", "user2"],
      ["SalesOrder created", "user1"],
    ]);
    expect(entries[1].changes).toMatchObject({ releaseReason: { from: null, to: "Deposit agreed" } });
  });

  it("records what a payment did to the invoice", async () => {
    const id = await t.api.customer();
    const invoice = await t.api.invoice(id, 100);
    const payment = await t.api.as("user2").pay(id, 60);
    const [paid] = await audit(`entityType=Invoice&entityId=${invoice.id}&action=updated`);
    expect([paid.actor, paid.changes.paid]).toEqual(["user2", { from: 0, to: 60 }]);
    const [allocation] = await audit("entityType=Allocation");
    expect(allocation.changes).toMatchObject({ creditId: payment.id, invoiceId: invoice.id, amount: 60 });
  });

  it("records a changed limit and nothing else from the request", async () => {
    const id = await t.api.customer();
    const details = { name: "Customer A", email: "customer1@example.com", creditLimit: 2_500, colour: "red" };
    ok(await t.client.put(`/api/customers/${id}`, details));
    const [entry] = await audit(`entityType=Customer&entityId=${id}&action=updated`);
    expect(entry.changes).toEqual({ creditLimit: { from: 1_000, to: 2_500 } });
  });

  it("filters by actor and time, and checks its filters", async () => {
    await t.api.customer();
    t.goToDay(2);
    await t.api.as("user8").customer();
    expect(await audit("actor=USER8")).toHaveLength(1);
    expect((await audit("from=2026-03-17")).map((e) => e.actor)).toEqual(["user8"]);
    expect((await audit("to=2026-03-17")).map((e) => e.actor)).toEqual(["user1"]);
    expect(fieldErrors(problem(await t.client.get("/api/audit?from=2026-03-20&to=2026-03-10"), 400), "to")).toEqual([
      "Must be on or after from.",
    ]);
  });

  it("calls a request without an actor anonymous", async () => {
    const payload = { code: "CUST-A", name: "Customer A", email: "customer1@example.com", creditLimit: 10 };
    const response = await t.app.server.inject({ method: "POST", url: "/api/customers", payload });
    expect(response.statusCode).toBe(201);
    expect((await audit("entityType=Customer&actor=anonymous")).map((e) => e.summary)).toEqual(["Customer created"]);
  });
});
