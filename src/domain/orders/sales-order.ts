import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, type DomainEvent } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { StatusTransitions } from "../common/status-transitions.js";
import type { HoldCode, HoldReason } from "./credit-check.js";

export const OrderStatuses = ["Open", "OnHold", "Invoiced", "Cancelled"] as const;
export type OrderStatus = (typeof OrderStatuses)[number];

export interface OrderState {
  id: number;
  version: number;
  number: string;
  customerId: number;
  amount: number;
  reference: string | null;
  status: OrderStatus;
  /** Why it is or was on hold. */
  holdReasons: readonly HoldReason[];
  releaseReason: string | null;
  releasedBy: string | null;
  placedOn: DateOnly;
  placedBy: string;
}

interface OrderEvent extends DomainEvent {
  readonly orderId: number;
  readonly orderNumber: string;
  readonly customerId: number;
}

export interface OrderHeld extends OrderEvent {
  readonly type: "OrderHeld";
  readonly amount: number;
  readonly reasons: readonly HoldCode[];
}

export interface HoldReleased extends OrderEvent {
  readonly type: "HoldReleased";
  readonly reason: string;
  readonly releasedBy: string;
}

export class SalesOrder extends AggregateRoot {
  static readonly ReferenceMaxLength = 100;
  static readonly ReasonMaxLength = 200;
  static readonly MaxAmount = 100_000_000;
  static readonly Transitions = new StatusTransitions<OrderStatus>("Order", OrderStatuses)
    .allow("Open", "OnHold", "Invoiced", "Cancelled")
    .allow("OnHold", "Open", "Cancelled");

  readonly state: Readonly<OrderState>;
  readonly #state: OrderState;

  private constructor(state: OrderState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static place(sequence: number, customerId: number, amount: number, reference: string | null, actor: string, now: Date): SalesOrder {
    return new SalesOrder({
      id: 0,
      version: 0,
      number: `SO-${String(sequence).padStart(6, "0")}`,
      customerId,
      amount: Guard.range(amount, "Amount", 0.01, SalesOrder.MaxAmount),
      reference: Guard.optionalText(reference, "Reference", SalesOrder.ReferenceMaxLength),
      status: "Open",
      holdReasons: [],
      releaseReason: null,
      releasedBy: null,
      placedOn: dateOf(now),
      placedBy: actor,
    });
  }

  static restore(state: OrderState): SalesOrder {
    return new SalesOrder(state);
  }

  hold(reasons: readonly HoldReason[], now: Date): void {
    const wasHeld = this.#state.status === "OnHold";
    if (!wasHeld) {
      this.#moveTo("OnHold");
    }
    const s = this.#state;
    s.holdReasons = reasons;
    s.releaseReason = null;
    s.releasedBy = null;
    if (!wasHeld) {
      const { amount } = s;
      this.raise((): OrderHeld => ({ type: "OrderHeld", ...this.#about(now), amount, reasons: reasons.map((r) => r.code) }));
    }
  }

  release(reason: string, actor: string, now: Date): void {
    const text = Guard.text(reason, "Reason", SalesOrder.ReasonMaxLength);
    this.#moveTo("Open");
    this.#state.releaseReason = text;
    this.#state.releasedBy = actor;
    this.raise((): HoldReleased => ({ type: "HoldReleased", ...this.#about(now), reason: text, releasedBy: actor }));
  }

  changeAmount(amount: number): void {
    const { status, number } = this.#state;
    if (SalesOrder.Transitions.isFinal(status)) {
      throw new BusinessRuleError("order_closed", `Order ${number} is ${status} and can't change any more.`);
    }
    this.#state.amount = Guard.range(amount, "Amount", 0.01, SalesOrder.MaxAmount);
  }

  markInvoiced(): void {
    this.#moveTo("Invoiced");
  }

  cancel(): void {
    this.#moveTo("Cancelled");
  }

  #moveTo(status: OrderStatus): void {
    SalesOrder.Transitions.ensureCanTransition(this.#state.status, status);
    this.#state.status = status;
  }

  #about(now: Date): Omit<OrderEvent, "type"> {
    return { occurredAt: now, orderId: this.id, orderNumber: this.#state.number, customerId: this.#state.customerId };
  }
}
