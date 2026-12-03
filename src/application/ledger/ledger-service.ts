import { z } from "zod";
import { addDays, dateOf, daysBetween, type DateOnly } from "../../domain/common/dates.js";
import { BusinessRuleError } from "../../domain/common/errors.js";
import { round, sumBy } from "../../domain/common/numbers.js";
import { overdueOn } from "../../domain/ledger/aging.js";
import { Credit, CreditKinds, CreditStatuses, type CreditKind, type CreditState } from "../../domain/ledger/credit.js";
import { Invoice, type InvoiceDetails, type InvoiceState } from "../../domain/ledger/invoice.js";
import { mapPage, type Paged } from "../common/paging.js";
import {
  checkDateRange,
  id,
  number,
  object,
  optionalDate,
  optionalId,
  optionalText,
  pagingShape,
  parse,
  query,
  text,
} from "../common/validation.js";
import type { Tx } from "../customers/accounts.js";
import { found, type AppUnitOfWork } from "../repositories.js";
import { settle } from "./settlement.js";

const amount = () => number({ min: 0, max: Invoice.MaxAmount, decimals: 2 });

const invoiceRequest = object({
  customerId: id(),
  amount: amount(),
  issuedOn: optionalDate(),
  reference: optionalText(Invoice.ReferenceMaxLength),
});

const paymentRequest = object({ customerId: id(), amount: amount(), date: optionalDate(), reference: text(Credit.ReferenceMaxLength) });

const creditNoteRequest = object({
  customerId: id(),
  amount: amount(),
  date: optionalDate(),
  reference: text(Credit.ReferenceMaxLength),
  invoiceId: optionalId(),
});

const reverseRequest = object({ reason: text(Credit.ReasonMaxLength) });

const period = { from: query.date(), to: query.date() };

const invoiceQuery = z
  .object({ customerId: query.id(), isPaid: query.boolean(), isOverdue: query.boolean(), ...period, ...pagingShape })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

const creditQuery = z
  .object({
    customerId: query.id(),
    kind: query.oneOf(CreditKinds),
    status: query.oneOf(CreditStatuses),
    ...period,
    ...pagingShape,
  })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

const summaryQuery = z.object({ days: query.integer(30, 365) });

export interface InvoiceDto extends Omit<InvoiceState, "version"> {
  outstanding: number;
  daysOverdue: number;
}

export interface CreditDto extends Omit<CreditState, "version"> {
  unallocated: number;
  invoices: { invoiceId: number; invoiceNumber: string; amount: number }[];
}

export interface LedgerSummaryDto {
  asOf: DateOnly;
  unpaid: number;
  overdue: number;
  onAccount: number;
  /** Average days customers take to pay: what is unpaid against what was invoiced in the last days. */
  daysSalesOutstanding: number | null;
}

export class LedgerService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  invoices(input: unknown): Paged<InvoiceDto> {
    const { isOverdue, ...filter } = parse(invoiceQuery, input);
    return this.#uow.read((tx) => {
      const today = dateOf(tx.now);
      return mapPage(tx.invoices.list({ ...filter, overdueOn: isOverdue ? today : undefined }), (invoice) => invoiceDto(invoice, today));
    });
  }

  invoice(id: number): InvoiceDto {
    return this.#uow.read((tx) => invoiceDto(found(tx.invoices.get(id), "Invoice", id), dateOf(tx.now)));
  }

  issue(actor: string, input: unknown): Promise<InvoiceDto> {
    const request = parse(invoiceRequest, input);
    return this.#uow.write(actor, (tx) => {
      const details = { ...request, issuedOn: request.issuedOn ?? dateOf(tx.now), orderId: null };
      return invoiceDto(issueInvoice(tx, details), dateOf(tx.now));
    });
  }

  credits(input: unknown): Paged<CreditDto> {
    const filter = parse(creditQuery, input);
    return this.#uow.read((tx) => mapPage(tx.credits.list(filter), (credit) => creditDto(tx, credit)));
  }

  credit(id: number): CreditDto {
    return this.#uow.read((tx) => creditDto(tx, found(tx.credits.get(id), "Credit", id)));
  }

  receivePayment(actor: string, input: unknown): Promise<CreditDto> {
    return this.#post(actor, "Payment", { ...parse(paymentRequest, input), invoiceId: null });
  }

  /** Credits a customer. With an invoice, that one is paid before the oldest. */
  issueCreditNote(actor: string, input: unknown): Promise<CreditDto> {
    return this.#post(actor, "CreditNote", parse(creditNoteRequest, input));
  }

  reverse(actor: string, id: number, input: unknown): Promise<CreditDto> {
    const { reason } = parse(reverseRequest, input);
    return this.#uow.write(actor, (tx) => {
      const credit = found(tx.credits.get(id), "Credit", id);
      credit.reverse(reason, tx.invoices.byIds([...credit.paidInvoices().keys()]), tx.now);
      settle(tx, found(tx.customers.get(credit.state.customerId), "Customer", credit.state.customerId));
      return creditDto(tx, credit);
    });
  }

  summary(input: unknown): LedgerSummaryDto {
    const { days = 90 } = parse(summaryQuery, input);
    return this.#uow.read((tx) => {
      const asOf = dateOf(tx.now);
      const open = [...tx.invoices.openOn(asOf).values()].flat();
      const unpaid = sumBy(open, (invoice) => invoice.outstanding);
      const invoiced = tx.invoices.total(addDays(asOf, 1 - days), asOf);
      return {
        asOf,
        unpaid,
        overdue: overdueOn(open, asOf).amount,
        onAccount: sumBy(tx.credits.onAccount(asOf).values(), (balance) => balance),
        daysSalesOutstanding: invoiced > 0 ? round((unpaid / invoiced) * days, 1) : null,
      };
    });
  }

  #post(actor: string, kind: CreditKind, request: z.output<typeof creditNoteRequest>): Promise<CreditDto> {
    return this.#uow.write(actor, (tx) => {
      const { customerId, amount, reference, invoiceId } = request;
      const customer = found(tx.customers.get(customerId), "Customer", customerId);
      const date = request.date ?? dateOf(tx.now);
      const credit = tx.credits.add(Credit.post({ customerId, kind, date, amount, reference }, tx.actor, tx.now));
      if (invoiceId !== null) {
        payFirst(credit, found(tx.invoices.get(invoiceId), "Invoice", invoiceId));
      }
      settle(tx, customer);
      return creditDto(tx, credit);
    });
  }
}

function payFirst(credit: Credit, invoice: Invoice): void {
  if (invoice.state.customerId !== credit.state.customerId) {
    throw new BusinessRuleError("other_customer", `Invoice ${invoice.state.number} belongs to another customer.`);
  }
  const amount = Math.min(credit.unallocated, invoice.outstanding);
  if (amount > 0) {
    credit.payFor(invoice, amount);
  }
}

/** Issues an invoice on the customer's terms and pays it from the credit on account. */
export function issueInvoice(tx: Tx, details: InvoiceDetails): Invoice {
  const customer = found(tx.customers.get(details.customerId), "Customer", details.customerId);
  const invoice = tx.invoices.add(Invoice.issue(tx.invoices.count() + 1, details, customer.state.termsDays, tx.now));
  settle(tx, customer);
  return invoice;
}

export function invoiceDto(invoice: Invoice, today: DateOnly): InvoiceDto {
  const { version: _version, ...state } = invoice.state;
  const daysOverdue = invoice.outstanding > 0 ? Math.max(0, daysBetween(state.dueOn, today)) : 0;
  return { ...state, id: invoice.id, outstanding: invoice.outstanding, daysOverdue };
}

function creditDto(tx: Tx, credit: Credit): CreditDto {
  const { version: _version, ...state } = credit.state;
  const paid = credit.paidInvoices();
  const invoices = tx.invoices.byIds([...paid.keys()]);
  return {
    ...state,
    id: credit.id,
    unallocated: credit.unallocated,
    invoices: [...paid].map(([invoiceId, amount]) => ({ invoiceId, invoiceNumber: invoices.get(invoiceId)?.state.number ?? "", amount })),
  };
}
