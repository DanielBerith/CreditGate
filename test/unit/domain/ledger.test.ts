import { describe, expect, it } from "vitest";
import { InvalidStatusTransitionError } from "../../../src/domain/common/errors.js";
import { addAged, ageDebt, type AgedDebt } from "../../../src/domain/ledger/aging.js";
import { allocate } from "../../../src/domain/ledger/allocation.js";
import { paymentRecord } from "../../../src/domain/ledger/payment-record.js";
import { buildStatement, ledgerEntries } from "../../../src/domain/ledger/statement.js";
import { brokenRule, credit, invoice, Now, on, Today } from "../support/test-data.js";

describe("an invoice", () => {
  it("is due after the payment terms", () => {
    const i = invoice(120.5, "2026-02-27");
    expect(i.state).toMatchObject({ issuedOn: "2026-02-27", dueOn: "2026-03-29", amount: 120.5, paid: 0 });
    expect(i.state.number).toMatch(/^INV-\d{6}$/);
    expect(i.outstanding).toBe(120.5);
  });

  it("can't be issued in the future or without an amount", () => {
    expect(brokenRule(() => invoice(100, "2026-03-17"))).toBe("date_in_future");
    expect(brokenRule(() => invoice(0))).toBe("out_of_range");
  });

  it("is paid in parts and never more than its amount", () => {
    const i = invoice(100.3);
    expect(i.pay(60.1, "2026-03-12")).toBe("2026-03-12");
    expect(i.pay(0.2, "2026-03-05")).toBe("2026-03-05");
    expect([i.outstanding, i.state.lastPaidOn]).toEqual([40, "2026-03-12"]);
    expect(brokenRule(() => i.pay(40.01, Today))).toBe("invoice_overpaid");
    i.pay(40, Today);
    expect(i.outstanding).toBe(0);
  });

  it("counts a credit from before it was issued on its own date", () => {
    expect(invoice(100, "2026-03-05").pay(100, "2026-02-01")).toBe("2026-03-05");
  });

  it("counts later credits from the day a payment was taken back", () => {
    const i = invoice(100);
    i.pay(100, "2026-03-05");
    i.takeBack(100, "2026-03-14");
    expect([i.outstanding, i.state.lastPaidOn]).toEqual([100, null]);
    expect(i.pay(100, "2026-03-06")).toBe("2026-03-14");
  });
});

describe("a payment or credit note", () => {
  it("is spent on invoices until nothing is left", () => {
    const [first, second] = [invoice(60), invoice(100)];
    const c = credit(90);
    c.payFor(first, 60);
    c.payFor(second, 30);
    expect([c.unallocated, first.outstanding, second.outstanding]).toEqual([0, 0, 70]);
    expect(brokenRule(() => c.payFor(second, 0.01))).toBe("credit_used_up");
    expect([...c.paidInvoices()]).toEqual([
      [first.id, 60],
      [second.id, 30],
    ]);
  });

  it("needs a reference and a date that has been", () => {
    expect(brokenRule(() => credit(10, { reference: "" }))).toBe("required");
    expect(brokenRule(() => credit(10, { date: "2026-03-17" }))).toBe("date_in_future");
  });

  it("gives back what it paid when it is reversed", () => {
    const i = invoice(100);
    const c = credit(150);
    c.payFor(i, 100);
    c.reverse("Bounced", new Map([[i.id, i]]), on("2026-03-20"));
    expect(c.state).toMatchObject({ status: "Reversed", reversedOn: "2026-03-20", reversalReason: "Bounced" });
    expect([c.unallocated, i.outstanding, [...c.paidInvoices()]]).toEqual([0, 100, []]);
    expect(c.allocations.map((a) => [a.state.amount, a.state.date])).toEqual([
      [100, "2026-03-10"],
      [-100, "2026-03-20"],
    ]);
    expect(() => c.reverse("Again", new Map(), Now)).toThrow(InvalidStatusTransitionError);
  });

  it("stays posted when the reason is missing", () => {
    const c = credit(50);
    expect(brokenRule(() => c.reverse(" ", new Map(), Now))).toBe("required");
    expect(c.state.status).toBe("Posted");
  });
});

describe("allocating", () => {
  const payable = (id: number, dueOn: string, outstanding: number) => ({ id, dueOn, outstanding });
  const spendable = (id: number, date: string, unallocated: number) => ({ id, date, unallocated });

  it("pays the invoice that was due first", () => {
    const invoices = [payable(1, "2026-03-20", 50), payable(3, "2026-02-01", 30), payable(2, "2026-02-01", 20)];
    expect(allocate([spendable(9, Today, 75)], invoices)).toEqual([
      { creditId: 9, invoiceId: 2, amount: 20 },
      { creditId: 9, invoiceId: 3, amount: 30 },
      { creditId: 9, invoiceId: 1, amount: 25 },
    ]);
  });

  it("spends the oldest credit first", () => {
    const credits = [spendable(2, "2026-03-05", 40), spendable(1, "2026-03-01", 10.1)];
    expect(allocate(credits, [payable(5, Today, 30.3)])).toEqual([
      { creditId: 1, invoiceId: 5, amount: 10.1 },
      { creditId: 2, invoiceId: 5, amount: 20.2 },
    ]);
  });

  it("does nothing without credit or invoices", () => {
    expect([allocate([], [payable(1, Today, 5)]), allocate([spendable(1, Today, 5)], [])]).toEqual([[], []]);
  });
});

describe("aged debt", () => {
  it.each<[string, keyof AgedDebt]>([
    ["2026-04-01", "current"],
    ["2026-03-16", "current"],
    ["2026-03-15", "days1To30"],
    ["2026-02-14", "days1To30"],
    ["2026-02-13", "days31To60"],
    ["2026-01-15", "days31To60"],
    ["2026-01-14", "days61To90"],
    ["2025-12-16", "days61To90"],
    ["2025-12-15", "over90"],
  ])("puts an invoice that was due on %s in %s", (dueOn, bucket) => {
    const debt = ageDebt([{ id: 1, customerId: 7, number: "INV-1", dueOn, outstanding: 10.5 }], Today);
    const empty = { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0 };
    expect(debt).toEqual({ ...empty, total: 10.5, [bucket]: 10.5 });
  });

  it("adds up over customers", () => {
    const debt = { current: 1.1, days1To30: 2.2, days31To60: 0, days61To90: 0, over90: 5, total: 8.3 };
    expect(addAged([debt, debt])).toEqual({ current: 2.2, days1To30: 4.4, days31To60: 0, days61To90: 0, over90: 10, total: 16.6 });
    expect(addAged([]).total).toBe(0);
  });
});

describe("a statement", () => {
  const first = invoice(100, "2026-02-01");
  const second = invoice(80, "2026-03-02");
  const note = credit(30, { kind: "CreditNote", date: "2026-03-02", reference: "Damaged" });
  const bounced = credit(100, { date: "2026-02-20", reference: "Cheque 7" });
  bounced.reverse("Bounced", new Map(), on("2026-03-05"));
  const entries = ledgerEntries([first.state, second.state], [note.state, bounced.state]);

  it("has the balance after every line", () => {
    expect(buildStatement(entries, "2026-03-01", "2026-03-31")).toEqual({
      opening: 0,
      lines: [
        { date: "2026-03-02", type: "Invoice", reference: second.state.number, amount: 80, balance: 80 },
        { date: "2026-03-02", type: "CreditNote", reference: "Damaged", amount: -30, balance: 50 },
        { date: "2026-03-05", type: "Reversal", reference: "Cheque 7", amount: 100, balance: 150 },
      ],
      invoiced: 80,
      credited: -70,
      closing: 150,
    });
  });

  it("starts with the balance of everything before it and includes its last day", () => {
    const { opening, lines, closing } = buildStatement(entries, "2026-02-02", "2026-03-02");
    expect([opening, lines.map((line) => line.type), closing]).toEqual([100, ["Payment", "Invoice", "CreditNote"], 50]);
    expect(buildStatement(entries, "2026-01-01", "2026-01-31")).toMatchObject({ opening: 0, lines: [], closing: 0 });
  });
});

describe("a payment record", () => {
  const paidOn = (issuedOn: string, date: string) => {
    const i = invoice(100, issuedOn);
    i.pay(100, date);
    return i;
  };

  it("tells how late invoices were paid", () => {
    const paid = [paidOn("2026-01-01", "2026-01-21"), paidOn("2026-01-01", "2026-02-05"), paidOn("2026-01-10", "2026-02-19")];
    expect(paymentRecord(paid, "2026-01-01", Today)).toEqual({ invoices: 3, late: 2, averageDaysToPay: 31.7, averageDaysLate: 7.5 });
  });

  it("only counts what was settled in the period", () => {
    const paid = [paidOn("2026-01-01", "2026-01-21"), paidOn("2026-01-01", "2026-02-28")];
    expect(paymentRecord(paid, "2026-01-21", "2026-02-27").invoices).toBe(1);
    expect(paymentRecord(paid, "2026-03-01", Today)).toEqual({ invoices: 0, late: 0, averageDaysToPay: null, averageDaysLate: null });
  });
});
