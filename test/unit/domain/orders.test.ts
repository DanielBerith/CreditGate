import { describe, expect, it } from "vitest";
import { InvalidStatusTransitionError } from "../../../src/domain/common/errors.js";
import { checkCredit, type HoldReason } from "../../../src/domain/orders/credit-check.js";
import { OrderStatuses, type OrderStatus, type SalesOrder } from "../../../src/domain/orders/sales-order.js";
import { account, brokenRule, Now, order } from "../support/test-data.js";

const overLimit: HoldReason = { code: "OverLimit", message: "Too much" };

const moves: Record<OrderStatus, (o: SalesOrder) => void> = {
  Open: (o) => o.release("Deposit agreed", "user2", Now),
  OnHold: (o) => o.hold([overLimit], Now),
  Invoiced: (o) => o.markInvoiced(),
  Cancelled: (o) => o.cancel(),
};

const at = (status: OrderStatus) => {
  const o = order();
  if (status !== "Open") {
    moves[status](o);
  }
  o.dequeueEvents();
  return o;
};

const allowed: Record<OrderStatus, OrderStatus[]> = {
  Open: ["OnHold", "Invoiced", "Cancelled"],
  OnHold: ["OnHold", "Open", "Cancelled"],
  Invoiced: [],
  Cancelled: [],
};

describe("an order", () => {
  it("starts open with a number", () => {
    const { state } = order(250);
    expect(state).toMatchObject({ number: "SO-000012", amount: 250, status: "Open", placedOn: "2026-03-16", placedBy: "user1" });
    expect(brokenRule(() => order(0))).toBe("out_of_range");
  });

  describe.each(OrderStatuses)("that is %s", (from) => {
    it.each(OrderStatuses)("%s", (to) => {
      const o = at(from);
      if (allowed[from].includes(to)) {
        moves[to](o);
        expect(o.state.status).toBe(to);
      } else {
        expect(() => moves[to](o)).toThrow(InvalidStatusTransitionError);
        expect([o.state.status, o.dequeueEvents()]).toEqual([from, []]);
      }
    });
  });

  it("reports that it is held, once", () => {
    const o = order();
    o.hold([overLimit], Now);
    o.hold([{ code: "AccountOverdue", message: "Late" }], Now);
    expect(o.dequeueEvents()).toEqual([
      {
        type: "OrderHeld",
        occurredAt: Now,
        orderId: 5,
        orderNumber: "SO-000012",
        customerId: 7,
        amount: 500,
        reasons: ["OverLimit"],
      },
    ]);
    expect(o.state.holdReasons).toEqual([{ code: "AccountOverdue", message: "Late" }]);
  });

  it("is released with a reason, which a new hold clears", () => {
    const o = at("OnHold");
    expect(brokenRule(() => o.release(" ", "user2", Now))).toBe("required");
    expect(o.state.status).toBe("OnHold");
    o.release("Deposit agreed", "user2", Now);
    expect(o.state).toMatchObject({ releaseReason: "Deposit agreed", releasedBy: "user2", holdReasons: [overLimit] });
    expect(o.dequeueEvents()).toMatchObject([{ type: "HoldReleased", reason: "Deposit agreed", releasedBy: "user2" }]);
    o.hold([overLimit], Now);
    expect(o.state).toMatchObject({ releaseReason: null, releasedBy: null });
  });

  it.each<[OrderStatus, boolean]>([
    ["Open", true],
    ["OnHold", true],
    ["Invoiced", false],
    ["Cancelled", false],
  ])("that is %s can change its amount: %s", (status, canChange) => {
    const o = at(status);
    if (canChange) {
      o.changeAmount(750);
      expect(o.state).toMatchObject({ amount: 750, status });
    } else {
      expect(brokenRule(() => o.changeAmount(750))).toBe("order_closed");
    }
  });
});

describe("the credit check", () => {
  it("lets an order use what is available", () => {
    expect(checkCredit(account(), 6_000, 14)).toEqual([]);
  });

  it("holds an order over the limit", () => {
    expect(checkCredit(account(), 6_000.01, 14)).toEqual([
      { code: "OverLimit", message: "The order takes the exposure 0.01 over the credit limit." },
    ]);
  });

  it("holds an order while the account is overdue for too long", () => {
    const late = account({ overdue: { amount: 1_250, days: 15 } });
    expect(checkCredit(late, 10, 15)).toEqual([]);
    expect(checkCredit(late, 10, 14)).toEqual([
      { code: "AccountOverdue", message: "1,250.00 is overdue, the oldest by 15 days where 14 are allowed." },
    ]);
  });

  it("gives every reason", () => {
    const bad = account({ available: -50, overdue: { amount: 10, days: 1 } });
    expect(checkCredit(bad, 10, 0).map((reason) => reason.code)).toEqual(["OverLimit", "AccountOverdue"]);
  });
});
