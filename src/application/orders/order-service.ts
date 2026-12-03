import { z } from "zod";
import { dateOf } from "../../domain/common/dates.js";
import type { Account } from "../../domain/customers/account.js";
import type { Customer } from "../../domain/customers/customer.js";
import { checkCredit, type HoldReason } from "../../domain/orders/credit-check.js";
import { OrderStatuses, SalesOrder, type OrderState } from "../../domain/orders/sales-order.js";
import { mapPage, type Paged } from "../common/paging.js";
import { id, number, object, optionalText, pagingShape, parse, query, text } from "../common/validation.js";
import { accountOf, type Tx } from "../customers/accounts.js";
import { invoiceDto, issueInvoice, type InvoiceDto } from "../ledger/ledger-service.js";
import { found, type AppUnitOfWork } from "../repositories.js";

const amount = () => number({ min: 0, max: SalesOrder.MaxAmount, decimals: 2 });

const placeRequest = object({ customerId: id(), amount: amount(), reference: optionalText(SalesOrder.ReferenceMaxLength) });

const changeRequest = object({ amount: amount() });

const releaseRequest = object({ reason: text(SalesOrder.ReasonMaxLength) });

const orderQuery = z.object({ customerId: query.id(), status: query.oneOf(OrderStatuses), ...pagingShape });

const checkQuery = z.object({ amount: query.requiredNumber() });

export interface OrderDto extends Omit<OrderState, "version"> {
  customerCode: string;
}

export interface CreditCheckDto {
  customerId: number;
  amount: number;
  account: Account;
  reasons: HoldReason[];
}

export class OrderService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<OrderDto> {
    const filter = parse(orderQuery, input);
    return this.#uow.read((tx) => mapPage(tx.orders.list(filter), (order) => orderDto(tx, order)));
  }

  get(id: number): OrderDto {
    return this.#uow.read((tx) => orderDto(tx, found(tx.orders.get(id), "SalesOrder", id)));
  }

  /** Whether an order of an amount would be held, without placing it. */
  check(customerId: number, input: unknown): CreditCheckDto {
    const { amount } = parse(checkQuery, input);
    return this.#uow.read((tx) => {
      const customer = found(tx.customers.get(customerId), "Customer", customerId);
      const account = accountOf(tx, customer);
      return { customerId, amount, account, reasons: checkCredit(account, amount, customer.state.overdueDaysAllowed) };
    });
  }

  /** Places an order, on hold if the credit check fails. */
  place(actor: string, input: unknown): Promise<OrderDto> {
    const { customerId, amount, reference } = parse(placeRequest, input);
    return this.#uow.write(actor, (tx) => {
      const customer = found(tx.customers.get(customerId), "Customer", customerId);
      customer.ensureActive();
      const order = SalesOrder.place(tx.orders.count() + 1, customerId, amount, reference, tx.actor, tx.now);
      const reasons = reasonsToHold(tx, customer, order);
      tx.orders.add(order);
      if (reasons.length > 0) {
        order.hold(reasons, tx.now);
      }
      tx.save();
      return orderDto(tx, order);
    });
  }

  /** Changes the amount. A higher amount is checked again, and so is an order on hold. */
  changeAmount(actor: string, id: number, input: unknown): Promise<OrderDto> {
    const { amount } = parse(changeRequest, input);
    return this.#change(actor, id, (order, tx) => {
      const { status, amount: before } = order.state;
      order.changeAmount(amount);
      if (status === "OnHold" || amount > before) {
        recheck(tx, order);
      }
    });
  }

  release(actor: string, id: number, input: unknown): Promise<OrderDto> {
    const { reason } = parse(releaseRequest, input);
    return this.#change(actor, id, (order, tx) => order.release(reason, tx.actor, tx.now));
  }

  cancel(actor: string, id: number): Promise<OrderDto> {
    return this.#change(actor, id, (order) => order.cancel());
  }

  /** Checks every order a customer has on hold again, the oldest first, and releases those that fit now. */
  recheckHeld(actor: string, customerId: number): Promise<OrderDto[]> {
    return this.#uow.write(actor, (tx) => {
      found(tx.customers.get(customerId), "Customer", customerId);
      const held = tx.orders.held(customerId);
      held.forEach((order) => recheck(tx, order));
      return held.map((order) => orderDto(tx, order));
    });
  }

  invoice(actor: string, id: number): Promise<InvoiceDto> {
    return this.#uow.write(actor, (tx) => {
      const order = found(tx.orders.get(id), "SalesOrder", id);
      order.markInvoiced();
      const { customerId, amount, number } = order.state;
      const today = dateOf(tx.now);
      return invoiceDto(issueInvoice(tx, { customerId, orderId: id, issuedOn: today, amount, reference: number }), today);
    });
  }

  #change(actor: string, id: number, change: (order: SalesOrder, tx: Tx) => void): Promise<OrderDto> {
    return this.#uow.write(actor, (tx) => {
      const order = found(tx.orders.get(id), "SalesOrder", id);
      change(order, tx);
      return orderDto(tx, order);
    });
  }
}

function recheck(tx: Tx, order: SalesOrder): void {
  const customer = found(tx.customers.get(order.state.customerId), "Customer", order.state.customerId);
  const reasons = reasonsToHold(tx, customer, order);
  if (reasons.length > 0) {
    order.hold(reasons, tx.now);
  } else if (order.state.status === "OnHold") {
    order.release("Passed a new credit check", tx.actor, tx.now);
  }
}

/** Checks an order against the rest of the account. */
function reasonsToHold(tx: Tx, customer: Customer, order: SalesOrder): HoldReason[] {
  const account = accountOf(tx, customer);
  const counted = !order.isNew && order.state.status === "Open" ? order.state.amount : 0;
  const others = { ...account, available: account.available + counted };
  return checkCredit(others, order.state.amount, customer.state.overdueDaysAllowed);
}

function orderDto(tx: Tx, order: SalesOrder): OrderDto {
  const { version: _version, ...state } = order.state;
  return { ...state, id: order.id, customerCode: tx.customers.get(state.customerId)?.code ?? "" };
}
