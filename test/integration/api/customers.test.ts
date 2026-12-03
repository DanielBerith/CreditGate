import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, fieldErrors, ok, problem } from "../support/client.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("customers", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  const codes = async (query: string) => (await t.client.getOk(`/api/customers?${query}`)).items.map((c: any) => c.code);

  it("are created with their terms and an empty account", async () => {
    const response = await t.api.postCustomer({ code: "cust-a" });
    const customer = created(response);
    expect(response.location).toBe(`/api/customers/${customer.id}`);
    expect(customer).toMatchObject({ code: "CUST-A", termsDays: 30, overdueDaysAllowed: 14, isOverdue: false, reminderStage: "None" });
    expect(customer.account).toEqual({
      creditLimit: 1_000,
      unpaidInvoices: 0,
      openOrders: 0,
      exposure: 0,
      onAccount: 0,
      available: 1_000,
      overdue: { amount: 0, days: 0 },
    });
    expect(await t.client.getOk(`/api/customers/${customer.id}`)).toEqual(customer);
  });

  it("need their own code and valid details", async () => {
    await t.api.customer({ code: "CUST-A" });
    expect(problem(await t.api.postCustomer({ code: "cust-a" }), 409).detail).toBe("Customer code CUST-A is already in use.");
    const body = problem(await t.api.postCustomer({ name: "", email: "nobody", creditLimit: -1, termsDays: 1.5 }), 400);
    expect(Object.keys(body.errors).sort()).toEqual(["creditLimit", "email", "name", "termsDays"]);
    expect(fieldErrors(problem(await t.api.postCustomer({ creditLimit: 10.001 }), 400), "creditLimit")).toHaveLength(1);
  });

  it("can get another limit, which counts from the next order", async () => {
    const id = await t.api.customer();
    const details = { name: "Customer AA", email: "customer2@example.com", creditLimit: 400, termsDays: 14, overdueDaysAllowed: 0 };
    expect(ok(await t.client.put(`/api/customers/${id}`, details))).toMatchObject({ ...details, account: { available: 400 } });
    expect((await t.api.order(id, 500)).status).toBe("OnHold");
    expect((await t.api.invoice(id, 100)).dueOn).toBe("2026-03-30");
  });

  it("take no orders while inactive but can still be invoiced and pay", async () => {
    const id = await t.api.customer();
    expect(ok(await t.client.post(`/api/customers/${id}/deactivate`)).isActive).toBe(false);
    expect(problem(await t.api.postOrder(id, 10), 422).code).toBe("customer_inactive");
    await t.api.invoice(id, 100);
    await t.api.pay(id, 100);
    expect(problem(await t.client.post(`/api/customers/${id}/deactivate`), 422).code).toBe("customer_already_inactive");
    ok(await t.client.post(`/api/customers/${id}/activate`));
    await t.api.order(id, 10);
  });

  it("are filtered and paged", async () => {
    const late = await t.api.customer({ code: "A-1", name: "Customer 1" });
    const inactive = await t.api.customer({ code: "A-2", name: "Customer 2" });
    await t.api.customer({ code: "B-3", name: "Customer 3" });
    ok(await t.client.post(`/api/customers/${inactive}/deactivate`));
    await t.api.invoice(late, 100, "2026-02-01");
    await t.api.review();
    expect(await codes("search=a-")).toEqual(["A-1", "A-2"]);
    expect(await codes("search=customer%203")).toEqual(["B-3"]);
    expect(await codes("isActive=false")).toEqual(["A-2"]);
    expect(await codes("isOverdue=true")).toEqual(["A-1"]);
    expect(await codes("reminderStage=first")).toEqual(["A-1"]);
    expect(await codes("page=2&pageSize=2")).toEqual(["B-3"]);
  });
});
