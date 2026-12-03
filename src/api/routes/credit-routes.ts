import type { FastifyInstance } from "fastify";
import type { Services } from "../../application/services.js";
import { actorOf, created, idParam } from "../http.js";

export function customerRoutes(app: FastifyInstance, { customers, orders }: Services): void {
  const base = "/api/customers";
  const one = `${base}/:id`;
  app.get(base, async (request) => customers.list(request.query));
  app.get(one, async (request) => customers.get(idParam(request)));
  app.get(`${one}/statement`, async (request) => customers.statement(idParam(request), request.query));
  app.get(`${one}/payment-record`, async (request) => customers.paymentRecord(idParam(request), request.query));
  app.get(`${one}/credit-check`, async (request) => orders.check(idParam(request), request.query));
  app.post(base, async (request, reply) => created(reply, base, await customers.create(actorOf(request), request.body)));
  app.put(one, async (request) => customers.update(actorOf(request), idParam(request), request.body));
  app.post(`${one}/activate`, async (request) => customers.setActive(actorOf(request), idParam(request), true));
  app.post(`${one}/deactivate`, async (request) => customers.setActive(actorOf(request), idParam(request), false));
  app.post(`${one}/recheck-orders`, async (request) => orders.recheckHeld(actorOf(request), idParam(request)));

  app.get("/api/aged-debt", async (request) => customers.agedDebt(request.query));
  app.get("/api/exposure", async (request) => customers.exposure(request.query));
  app.post("/api/reviews", async (request) => customers.review(actorOf(request)));
}

export function ledgerRoutes(app: FastifyInstance, { ledger }: Services): void {
  app.get("/api/invoices", async (request) => ledger.invoices(request.query));
  app.get("/api/invoices/:id", async (request) => ledger.invoice(idParam(request)));
  app.post("/api/invoices", async (request, reply) => created(reply, "/api/invoices", await ledger.issue(actorOf(request), request.body)));

  app.get("/api/credits", async (request) => ledger.credits(request.query));
  app.get("/api/credits/:id", async (request) => ledger.credit(idParam(request)));
  app.post("/api/payments", async (request, reply) =>
    created(reply, "/api/credits", await ledger.receivePayment(actorOf(request), request.body)),
  );
  app.post("/api/credit-notes", async (request, reply) =>
    created(reply, "/api/credits", await ledger.issueCreditNote(actorOf(request), request.body)),
  );
  app.post("/api/credits/:id/reverse", async (request) => ledger.reverse(actorOf(request), idParam(request), request.body));
  app.get("/api/summary", async (request) => ledger.summary(request.query));
}

export function orderRoutes(app: FastifyInstance, { orders }: Services): void {
  const base = "/api/orders";
  const one = `${base}/:id`;
  app.get(base, async (request) => orders.list(request.query));
  app.get(one, async (request) => orders.get(idParam(request)));
  app.post(base, async (request, reply) => created(reply, base, await orders.place(actorOf(request), request.body)));
  app.put(one, async (request) => orders.changeAmount(actorOf(request), idParam(request), request.body));
  app.post(`${one}/release`, async (request) => orders.release(actorOf(request), idParam(request), request.body));
  app.post(`${one}/cancel`, async (request) => orders.cancel(actorOf(request), idParam(request)));
  app.post(`${one}/invoice`, async (request, reply) =>
    created(reply, "/api/invoices", await orders.invoice(actorOf(request), idParam(request))),
  );
}
