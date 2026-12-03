import { SystemActor, type Clock } from "../../application/common/ports.js";
import type { Services } from "../../application/services.js";
import { addDays, atTime, dateOf, type DateOnly } from "../../domain/common/dates.js";
import { ManualClock } from "../time/clocks.js";

const clerk = "user1";
const manager = "user2";
const HistoryDays = 150;

interface SampleCustomer {
  code: string;
  creditLimit: number;
  termsDays: number;
  /** Amount of the invoice issued every 30 days. */
  invoice: number;
  /** Days after an invoice at which it is paid, or null when it is never paid. */
  paysAfter: number | null;
  /** Stops paying this many days ago. */
  stoppedPaying?: number;
}

const sampleCustomers: SampleCustomer[] = [
  { code: "CUST-001", creditLimit: 50_000, termsDays: 30, invoice: 8_400, paysAfter: 25 },
  { code: "CUST-002", creditLimit: 20_000, termsDays: 30, invoice: 6_250.5, paysAfter: 30 },
  { code: "CUST-003", creditLimit: 40_000, termsDays: 30, invoice: 5_000, paysAfter: 40 },
  { code: "CUST-004", creditLimit: 30_000, termsDays: 14, invoice: 3_100, paysAfter: 10, stoppedPaying: 50 },
  { code: "CUST-005", creditLimit: 60_000, termsDays: 30, invoice: 4_800, paysAfter: null },
  { code: "CUST-006", creditLimit: 10_000, termsDays: 7, invoice: 1_200, paysAfter: 5, stoppedPaying: 30 },
];

/** Replays five months of invoices, payments and reminders, so the sample records pass the same rules as real ones. */
export async function seedSampleData(servicesAt: (clock: Clock) => Services, clock: Clock): Promise<boolean> {
  if (servicesAt(clock).customers.list({}).totalCount > 0) {
    return false;
  }
  const today = dateOf(clock.now());
  const day = (offset: number): DateOnly => addDays(today, offset);
  const past = new ManualClock(atTime(day(-HistoryDays), 8));
  const { customers, ledger } = servicesAt(past);

  const ids = new Map<string, number>();
  for (const [i, { code, creditLimit, termsDays }] of sampleCustomers.entries()) {
    const request = { code, name: `Customer ${i + 1}`, email: `customer${i + 1}@example.com`, creditLimit, termsDays };
    ids.set(code, (await customers.create(clerk, request)).id);
  }
  const idOf = (code: string) => ids.get(code) ?? 0;

  for (let offset = -HistoryDays; offset < 0; offset++) {
    past.set(atTime(day(offset), 8));
    for (const { code, invoice, paysAfter, stoppedPaying = 0 } of sampleCustomers) {
      const customerId = idOf(code);
      const sinceStart = offset + HistoryDays;
      if (sinceStart % 30 === 0) {
        await ledger.issue(clerk, { customerId, amount: invoice });
      }
      if (paysAfter !== null && sinceStart >= paysAfter && (sinceStart - paysAfter) % 30 === 0 && offset < -stoppedPaying) {
        await ledger.receivePayment(clerk, { customerId, amount: invoice, reference: `Bank ${day(offset)}` });
      }
    }
    await customers.review(SystemActor);
  }

  const now = servicesAt(clock);
  const order = (code: string, amount: number) => now.orders.place(clerk, { customerId: idOf(code), amount });
  const shipped = await order("CUST-001", 2_750);
  await now.orders.invoice(clerk, shipped.id);
  await order("CUST-001", 4_000);
  await order("CUST-002", 15_000);
  const trusted = await order("CUST-003", 38_000);
  await now.orders.release(manager, trusted.id, { reason: "Deposit agreed for this order" });
  await order("CUST-005", 900);
  const cancelled = await order("CUST-006", 12_000);
  await now.orders.cancel(clerk, cancelled.id);

  const customerId = idOf("CUST-002");
  await now.ledger.receivePayment(clerk, { customerId, amount: 7_000, reference: "Bank, rounded up" });
  await now.orders.recheckHeld(clerk, customerId);
  const bounced = await now.ledger.receivePayment(clerk, { customerId: idOf("CUST-004"), amount: 3_100, reference: "Cheque 100" });
  await now.ledger.reverse(clerk, bounced.id, { reason: "The cheque bounced" });
  await now.ledger.issueCreditNote(clerk, { customerId: idOf("CUST-003"), amount: 250, reference: "Damaged goods" });
  await now.customers.review(SystemActor);
  return true;
}
