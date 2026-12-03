import { addDays, dateOf, maxDate, type DateOnly } from "../common/dates.js";
import { AggregateRoot } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Formats } from "../common/formats.js";
import { Guard } from "../common/guard.js";
import { round } from "../common/numbers.js";

export interface InvoiceDetails {
  customerId: number;
  orderId: number | null;
  issuedOn: DateOnly;
  amount: number;
  reference: string | null;
}

export interface InvoiceState extends InvoiceDetails {
  id: number;
  version: number;
  number: string;
  dueOn: DateOnly;
  paid: number;
  lastPaidOn: DateOnly | null;
  /** When a payment was last taken back. */
  reopenedOn: DateOnly | null;
}

export class Invoice extends AggregateRoot {
  static readonly ReferenceMaxLength = 100;
  static readonly MaxAmount = 100_000_000;

  readonly state: Readonly<InvoiceState>;
  readonly #state: InvoiceState;

  private constructor(state: InvoiceState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static issue(sequence: number, details: InvoiceDetails, termsDays: number, now: Date): Invoice {
    const { customerId, orderId, issuedOn, amount, reference } = details;
    if (issuedOn > dateOf(now)) {
      throw new BusinessRuleError("date_in_future", `An invoice can't be issued on ${issuedOn}, which is still to come.`);
    }
    return new Invoice({
      id: 0,
      version: 0,
      number: `INV-${String(sequence).padStart(6, "0")}`,
      customerId,
      orderId,
      issuedOn,
      dueOn: addDays(issuedOn, termsDays),
      amount: Guard.range(amount, "Amount", 0.01, Invoice.MaxAmount),
      paid: 0,
      lastPaidOn: null,
      reopenedOn: null,
      reference: Guard.optionalText(reference, "Reference", Invoice.ReferenceMaxLength),
    });
  }

  static restore(state: InvoiceState): Invoice {
    return new Invoice(state);
  }

  get outstanding(): number {
    return round(this.#state.amount - this.#state.paid);
  }

  /** Pays it from a credit of <date> and returns the day that counts for the invoice. */
  pay(amount: number, date: DateOnly): DateOnly {
    const { number, issuedOn, lastPaidOn, reopenedOn } = this.#state;
    if (amount > this.outstanding) {
      throw new BusinessRuleError("invoice_overpaid", `Only ${Formats.amount(this.outstanding)} of invoice ${number} is unpaid.`);
    }
    const paidOn = maxDate(date, reopenedOn ?? issuedOn);
    this.#state.paid = round(this.#state.paid + amount);
    this.#state.lastPaidOn = maxDate(paidOn, lastPaidOn ?? paidOn);
    return paidOn;
  }

  takeBack(amount: number, date: DateOnly): void {
    this.#state.paid = round(this.#state.paid - amount);
    this.#state.lastPaidOn = null;
    this.#state.reopenedOn = date;
  }
}
