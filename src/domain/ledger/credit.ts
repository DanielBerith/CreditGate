import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, Entity } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Formats } from "../common/formats.js";
import { Guard } from "../common/guard.js";
import { round, sumBy } from "../common/numbers.js";
import { StatusTransitions } from "../common/status-transitions.js";
import type { Invoice } from "./invoice.js";

export const CreditKinds = ["Payment", "CreditNote"] as const;
export type CreditKind = (typeof CreditKinds)[number];

export const CreditStatuses = ["Posted", "Reversed"] as const;
export type CreditStatus = (typeof CreditStatuses)[number];

export interface CreditDetails {
  customerId: number;
  kind: CreditKind;
  date: DateOnly;
  amount: number;
  reference: string;
}

export interface CreditState extends CreditDetails {
  id: number;
  version: number;
  status: CreditStatus;
  reversedOn: DateOnly | null;
  reversalReason: string | null;
  postedBy: string;
}

export interface AllocationState {
  invoiceId: number;
  /** Negative when it was taken back. */
  amount: number;
  date: DateOnly;
}

/** An amount of a credit that went to an invoice. Entries are only added, so the balance of any past day can be worked out. */
export class Allocation extends Entity {
  readonly state: Readonly<AllocationState>;

  constructor(id: number, state: AllocationState) {
    super(id);
    this.state = state;
  }
}

/** A payment or credit note that lowers what a customer owes. */
export class Credit extends AggregateRoot {
  static readonly ReferenceMaxLength = 100;
  static readonly ReasonMaxLength = 200;
  static readonly MaxAmount = 100_000_000;
  static readonly Transitions = new StatusTransitions<CreditStatus>("Credit", CreditStatuses).allow("Posted", "Reversed");

  readonly state: Readonly<CreditState>;
  readonly #state: CreditState;
  readonly #allocations: Allocation[];

  private constructor(state: CreditState, allocations: readonly Allocation[]) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
    this.#allocations = [...allocations];
  }

  static post(details: CreditDetails, actor: string, now: Date): Credit {
    const { customerId, kind, date, amount, reference } = details;
    if (date > dateOf(now)) {
      throw new BusinessRuleError("date_in_future", `A credit on ${date} is still to come.`);
    }
    return new Credit(
      {
        id: 0,
        version: 0,
        customerId,
        kind,
        date,
        amount: Guard.range(amount, "Amount", 0.01, Credit.MaxAmount),
        reference: Guard.text(reference, "Reference", Credit.ReferenceMaxLength),
        status: "Posted",
        reversedOn: null,
        reversalReason: null,
        postedBy: actor,
      },
      [],
    );
  }

  static restore(state: CreditState, allocations: readonly Allocation[]): Credit {
    return new Credit(state, allocations);
  }

  get allocations(): readonly Allocation[] {
    return this.#allocations;
  }

  get unallocated(): number {
    const { status, amount } = this.#state;
    return status === "Reversed" ? 0 : round(amount - sumBy(this.#allocations, (a) => a.state.amount));
  }

  payFor(invoice: Invoice, amount: number): void {
    if (amount > this.unallocated) {
      throw new BusinessRuleError("credit_used_up", `Only ${Formats.amount(this.unallocated)} of ${this.#state.reference} is left.`);
    }
    const date = invoice.pay(amount, this.#state.date);
    this.#allocations.push(new Allocation(0, { invoiceId: invoice.id, amount, date }));
  }

  /** What it paid per invoice. */
  paidInvoices(): Map<number, number> {
    const paid = new Map<number, number>();
    for (const { state } of this.#allocations) {
      paid.set(state.invoiceId, round((paid.get(state.invoiceId) ?? 0) + state.amount));
    }
    return new Map([...paid].filter(([, amount]) => amount > 0));
  }

  /** Takes back a payment that bounced or was entered by mistake. */
  reverse(reason: string, invoices: ReadonlyMap<number, Invoice>, now: Date): void {
    Credit.Transitions.ensureCanTransition(this.#state.status, "Reversed");
    const text = Guard.text(reason, "Reason", Credit.ReasonMaxLength);
    const date = dateOf(now);
    for (const [invoiceId, amount] of this.paidInvoices()) {
      invoices.get(invoiceId)?.takeBack(amount, date);
      this.#allocations.push(new Allocation(0, { invoiceId, amount: -amount, date }));
    }
    this.#state.status = "Reversed";
    this.#state.reversedOn = date;
    this.#state.reversalReason = text;
  }
}
