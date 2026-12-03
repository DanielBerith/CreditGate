import { SystemActor } from "../application/common/ports.js";
import type { AccountOverdue, ReminderStageChanged } from "../domain/customers/customer.js";
import type { HoldReleased, OrderHeld } from "../domain/orders/sales-order.js";
import { DailyJob } from "../infrastructure/jobs/daily-job.js";
import { applyMigrations, openDatabase } from "../infrastructure/persistence/database.js";
import { seedSampleData } from "../infrastructure/seeding/sample-data.js";
import { SystemClock } from "../infrastructure/time/clocks.js";
import { buildApp } from "./app.js";
import { readBoolean, readInteger, readText, readTimeOfDay } from "./settings.js";

const env = process.env;
const port = readInteger(env, "PORT", 5095, 1, 65535);
const host = readText(env, "HOST", "127.0.0.1");
const databasePath = readText(env, "DATABASE_PATH", "creditgate.db");
const seed = readBoolean(env, "SEED_SAMPLE_DATA", true);
const jobEnabled = readBoolean(env, "DAILY_JOB_ENABLED", true);
const minuteOfDay = readTimeOfDay(env, "DAILY_JOB_TIME", "03:00");
const level = readText(env, "LOG_LEVEL", "info");

const database = openDatabase(databasePath);
applyMigrations(database);
const clock = new SystemClock();
const { server, services, events, servicesAt } = buildApp({ database, clock, logger: { level } });

if (seed) {
  const seeded = await seedSampleData(servicesAt, clock);
  server.log.info(seeded ? "Sample data added." : "Sample data already present.");
}

events.register<OrderHeld>("OrderHeld", (e) => server.log.info(`Order ${e.orderNumber} is on hold: ${e.reasons.join(", ")}.`));
events.register<HoldReleased>("HoldReleased", (e) => server.log.info(`Order ${e.orderNumber} was released by ${e.releasedBy}.`));
events.register<AccountOverdue>("AccountOverdue", (e) => server.log.info(`Customer ${e.customerCode} is ${e.days} days overdue.`));
events.register<ReminderStageChanged>("ReminderStageChanged", (e) =>
  server.log.info(`Reminder stage of ${e.customerCode} went from ${e.from} to ${e.to}.`),
);

if (jobEnabled) {
  const job = new DailyJob({
    name: "Account review",
    clock,
    minuteOfDay,
    work: async () => {
      const review = await services.customers.review(SystemActor);
      return `${review.overdue} of ${review.customers} accounts overdue, ${review.stages.length} reminder stages changed`;
    },
    logger: { info: (message) => server.log.info(message), error: (message, error) => server.log.error({ err: error }, message) },
  });
  job.start();
  server.addHook("onClose", async () => job.stop());
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}

await server.listen({ port, host });
