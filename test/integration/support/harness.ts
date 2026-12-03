import { buildApp, type App } from "../../../src/api/app.js";
import { addDays } from "../../../src/domain/common/dates.js";
import { applyMigrations, openDatabase } from "../../../src/infrastructure/persistence/database.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { created, EventRecorder, ok, TestClient, uniqueCode, type ApiResponse } from "./client.js";

/** Monday 16 March 2026, 09:00 UTC. */
export const StartTime = new Date("2026-03-16T09:00:00Z");
export const Today = "2026-03-16";
export const EventTypes = ["OrderHeld", "HoldReleased", "AccountOverdue", "ReminderStageChanged"] as const;

export interface TestApp {
  app: App;
  clock: ManualClock;
  client: TestClient;
  api: CreditApi;
  events: EventRecorder;
  /** Moves to the morning <days> days after the start. */
  goToDay(days: number): void;
  close(): Promise<void>;
}

/** The API on an in-memory database of its own, with a clock that moves only when told to. */
export async function startApp(options: { seed?: boolean; now?: string } = {}): Promise<TestApp> {
  const database = openDatabase(":memory:");
  applyMigrations(database);
  const clock = new ManualClock(options.now ? new Date(options.now) : StartTime);
  const app = buildApp({ database, clock });
  if (options.seed) {
    await seedSampleData(app.servicesAt, clock);
  }
  const events = new EventRecorder();
  for (const type of EventTypes) {
    app.events.register(type, events.handle);
  }
  await app.server.ready();
  const client = new TestClient(app.server);
  const goToDay = (days: number) => clock.set(new Date(`${addDays(Today, days)}T09:00:00Z`));
  return { app, clock, client, api: new CreditApi(client), events, goToDay, close: () => app.server.close() };
}

/** Shortcuts for the accounts of customers over HTTP. */
export class CreditApi {
  readonly client: TestClient;

  constructor(client: TestClient) {
    this.client = client;
  }

  as(actor: string): CreditApi {
    return new CreditApi(this.client.as(actor));
  }

  postCustomer(overrides: Record<string, unknown> = {}): Promise<ApiResponse> {
    const details = { name: "Customer A", email: "customer1@example.com", creditLimit: 1_000 };
    return this.client.post("/api/customers", { code: uniqueCode("C-"), ...details, ...overrides });
  }

  /** The id of a customer with a limit of 1,000, 30 days to pay and 14 days of grace. */
  async customer(overrides: Record<string, unknown> = {}): Promise<number> {
    return created(await this.postCustomer(overrides)).id;
  }

  async account(customerId: number): Promise<any> {
    return (await this.client.getOk(`/api/customers/${customerId}`)).account;
  }

  async invoice(customerId: number, amount: number, issuedOn?: string): Promise<any> {
    return created(await this.client.post("/api/invoices", { customerId, amount, issuedOn }));
  }

  getInvoice(id: number): Promise<any> {
    return this.client.getOk(`/api/invoices/${id}`);
  }

  async pay(customerId: number, amount: number, date?: string): Promise<any> {
    return created(await this.client.post("/api/payments", { customerId, amount, date, reference: "Bank 100" }));
  }

  postNote(customerId: number, amount: number, invoiceId?: number): Promise<ApiResponse> {
    return this.client.post("/api/credit-notes", { customerId, amount, invoiceId, reference: "Damaged goods" });
  }

  reverse(creditId: number, reason = "The cheque bounced"): Promise<ApiResponse> {
    return this.client.post(`/api/credits/${creditId}/reverse`, { reason });
  }

  postOrder(customerId: number, amount: number): Promise<ApiResponse> {
    return this.client.post("/api/orders", { customerId, amount });
  }

  async order(customerId: number, amount: number): Promise<any> {
    return created(await this.postOrder(customerId, amount));
  }

  step(orderId: number, action: "release" | "cancel" | "invoice", body?: Record<string, unknown>): Promise<ApiResponse> {
    return this.client.post(`/api/orders/${orderId}/${action}`, body);
  }

  async review(): Promise<any> {
    return ok(await this.client.post("/api/reviews"));
  }
}
