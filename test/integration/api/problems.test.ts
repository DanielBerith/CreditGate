import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fieldErrors, problem } from "../support/client.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("problem responses", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it.each([
    "/api/customers/99999",
    "/api/customers/99999/statement",
    "/api/customers/99999/payment-record",
    "/api/customers/99999/credit-check?amount=1",
    "/api/invoices/99999",
    "/api/credits/99999",
    "/api/orders/99999",
    "/api/orders/abc",
  ])("say %s was not found", async (url) => {
    expect(problem(await t.client.get(url), 404).detail).toMatch(/was not found\.$/);
  });

  it("say no endpoint answers an unknown route", async () => {
    expect(problem(await t.client.get("/api/nothing-here"), 404).detail).toBe("No endpoint answers GET /api/nothing-here.");
  });

  it.each([
    ["/api/customers", '{"code":'],
    ["/api/orders", "[1,2]"],
  ])("call an unreadable body sent to %s a bad request", async (url, payload) => {
    problem(await t.client.raw("POST", url, payload), 400);
  });

  it("refuse a body that is not JSON", async () => {
    problem(await t.client.raw("POST", "/api/payments", "amount=10", "application/x-www-form-urlencoded"), 415);
  });

  it.each([
    ["/api/customers?isActive=maybe", "isActive"],
    ["/api/customers?reminderStage=Angry", "reminderStage"],
    ["/api/customers/1/statement?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/invoices?isPaid=2", "isPaid"],
    ["/api/invoices?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/credits?kind=Gift", "kind"],
    ["/api/orders?status=Lost", "status"],
    ["/api/orders?pageSize=101", "pageSize"],
    ["/api/aged-debt?asOf=2026-02-30", "asOf"],
    ["/api/summary?days=29", "days"],
    ["/api/audit?action=Moved", "action"],
  ])("name the field of a wrong filter in %s", async (url, field) => {
    expect(fieldErrors(problem(await t.client.get(url), 400), field)).not.toEqual([]);
  });

  it("give a code and a message for a broken rule", async () => {
    const id = await t.api.customer({ code: "CUST-A" });
    await t.client.post(`/api/customers/${id}/deactivate`);
    expect(problem(await t.api.postOrder(id, 10), 422)).toMatchObject({
      status: 422,
      title: "A business rule was broken.",
      code: "customer_inactive",
      detail: "Customer CUST-A is inactive and takes no new orders.",
    });
  });
});
