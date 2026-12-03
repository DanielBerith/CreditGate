import { switchActive } from "../common/active.js";
import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, type DomainEvent } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import type { Overdue } from "../ledger/aging.js";
import { nextStage, type ReminderStage } from "./reminders.js";

export interface CustomerDetails {
  name: string;
  email: string;
  creditLimit: number;
  /** Days between an invoice and its due date. */
  termsDays: number;
  /** Days an invoice may be overdue before orders are held. */
  overdueDaysAllowed: number;
}

export interface CustomerState extends CustomerDetails {
  id: number;
  version: number;
  code: string;
  isOverdue: boolean;
  reminderStage: ReminderStage;
  stageChangedOn: DateOnly | null;
  isActive: boolean;
  createdAt: Date;
}

interface CustomerEvent extends DomainEvent {
  readonly customerId: number;
  readonly customerCode: string;
}

export interface AccountOverdue extends CustomerEvent {
  readonly type: "AccountOverdue";
  readonly amount: number;
  readonly days: number;
}

export interface ReminderStageChanged extends CustomerEvent {
  readonly type: "ReminderStageChanged";
  readonly from: ReminderStage;
  readonly to: ReminderStage;
}

export class Customer extends AggregateRoot {
  static readonly CodeMaxLength = 20;
  static readonly NameMaxLength = 150;
  static readonly EmailMaxLength = 200;
  static readonly MaxLimit = 100_000_000;

  readonly state: Readonly<CustomerState>;
  readonly #state: CustomerState;

  private constructor(state: CustomerState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static create(code: string, details: CustomerDetails, now: Date): Customer {
    const customer = new Customer({
      id: 0,
      version: 0,
      code: Guard.code(code, "Code", Customer.CodeMaxLength),
      name: "",
      email: "",
      creditLimit: 0,
      termsDays: 0,
      overdueDaysAllowed: 0,
      isOverdue: false,
      reminderStage: "None",
      stageChangedOn: null,
      isActive: true,
      createdAt: now,
    });
    customer.update(details);
    return customer;
  }

  static restore(state: CustomerState): Customer {
    return new Customer(state);
  }

  get code(): string {
    return this.#state.code;
  }

  update(details: CustomerDetails): void {
    const s = this.#state;
    s.name = Guard.text(details.name, "Name", Customer.NameMaxLength);
    s.email = Guard.text(details.email, "Email", Customer.EmailMaxLength);
    s.creditLimit = Guard.range(details.creditLimit, "Credit limit", 0, Customer.MaxLimit);
    s.termsDays = Guard.range(details.termsDays, "Payment terms", 0, 365);
    s.overdueDaysAllowed = Guard.range(details.overdueDaysAllowed, "Overdue days allowed", 0, 365);
  }

  setActive(isActive: boolean): void {
    this.#state.isActive = switchActive(this.#state.isActive, isActive, "Customer", this.code);
  }

  ensureActive(): void {
    if (!this.#state.isActive) {
      throw new BusinessRuleError("customer_inactive", `Customer ${this.code} is inactive and takes no new orders.`);
    }
  }

  /** Notices that the account became overdue, or that everything overdue was paid. */
  review(overdue: Overdue, now: Date): void {
    const s = this.#state;
    const isOverdue = overdue.days > 0;
    if (isOverdue && !s.isOverdue) {
      const { amount, days } = overdue;
      this.raise((): AccountOverdue => ({ type: "AccountOverdue", ...this.#about(now), amount, days }));
    }
    s.isOverdue = isOverdue;
    if (!isOverdue) {
      this.#setStage("None", now);
    }
  }

  /** Moves to the next reminder once it is time. */
  remind(overdue: Overdue, now: Date): void {
    const { reminderStage, stageChangedOn } = this.#state;
    this.#setStage(nextStage(reminderStage, stageChangedOn, overdue.days, dateOf(now)), now);
  }

  #setStage(stage: ReminderStage, now: Date): void {
    const s = this.#state;
    const from = s.reminderStage;
    if (stage !== from) {
      s.reminderStage = stage;
      s.stageChangedOn = dateOf(now);
      this.raise((): ReminderStageChanged => ({ type: "ReminderStageChanged", ...this.#about(now), from, to: stage }));
    }
  }

  #about(now: Date): Omit<CustomerEvent, "type"> {
    return { occurredAt: now, customerId: this.id, customerCode: this.code };
  }
}
