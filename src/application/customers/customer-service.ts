import { z } from "zod";
import { dateOf, type DateOnly } from "../../domain/common/dates.js";
import type { Account } from "../../domain/customers/account.js";
import { Customer, type CustomerState } from "../../domain/customers/customer.js";
import { ReminderStages, type ReminderStage } from "../../domain/customers/reminders.js";
import { addAged, ageDebt, type AgedDebt } from "../../domain/ledger/aging.js";
import { paymentRecord, type PaymentRecord } from "../../domain/ledger/payment-record.js";
import { buildStatement, ledgerEntries, type Statement } from "../../domain/ledger/statement.js";
import { ConflictError } from "../common/errors.js";
import { mapPage, pageOf, type Paged } from "../common/paging.js";
import { periodOf, periodQuery, type Period } from "../common/period.js";
import { code, email, integer, number, object, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork } from "../repositories.js";
import { accountOf, accountsOf } from "./accounts.js";

const details = {
  name: text(Customer.NameMaxLength),
  email: email(Customer.EmailMaxLength),
  creditLimit: number({ min: 0, minInclusive: true, max: Customer.MaxLimit, decimals: 2 }),
  termsDays: integer(0, 365).default(30),
  overdueDaysAllowed: integer(0, 365).default(14),
};

const createRequest = object({ code: code(Customer.CodeMaxLength), ...details });

const updateRequest = object(details);

const customerQuery = z.object({
  search: query.text(),
  isActive: query.boolean(),
  isOverdue: query.boolean(),
  reminderStage: query.oneOf(ReminderStages),
  ...pagingShape,
});

const agedQuery = z.object({ asOf: query.date(), ...pagingShape });

const exposureQuery = z.object({ minUsed: query.integer(0, 1_000), ...pagingShape });

export type CustomerDto = Omit<CustomerState, "version">;

export interface CustomerAccountDto extends CustomerDto {
  account: Account;
}

export interface StatementDto extends Period, Statement {
  customerId: number;
  customerCode: string;
  aged: AgedDebt;
}

export interface PaymentRecordDto extends Period, PaymentRecord {
  customerId: number;
  customerCode: string;
}

interface CustomerRef {
  customerId: number;
  customerCode: string;
  customerName: string;
}

export interface AgedDebtDto {
  asOf: DateOnly;
  totals: AgedDebt;
  customers: Paged<CustomerRef & AgedDebt & { onAccount: number }>;
}

export interface ExposureDto extends CustomerRef, Account {
  /** Percentage of the credit limit in use. */
  used: number;
}

export interface ReviewDto {
  date: DateOnly;
  customers: number;
  overdue: number;
  stages: { customerId: number; customerCode: string; from: ReminderStage; to: ReminderStage }[];
}

export class CustomerService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<CustomerDto> {
    const filter = parse(customerQuery, input);
    return this.#uow.read((tx) => mapPage(tx.customers.list(filter), customerDto));
  }

  get(id: number): CustomerAccountDto {
    return this.#uow.read((tx) => {
      const customer = found(tx.customers.get(id), "Customer", id);
      return { ...customerDto(customer), account: accountOf(tx, customer) };
    });
  }

  create(actor: string, input: unknown): Promise<CustomerAccountDto> {
    const request = parse(createRequest, input);
    return this.#uow.write(actor, (tx) => {
      const customer = Customer.create(request.code, request, tx.now);
      if (tx.customers.codeTaken(customer.code)) {
        throw new ConflictError(`Customer code ${customer.code} is already in use.`);
      }
      tx.customers.add(customer);
      tx.save();
      return { ...customerDto(customer), account: accountOf(tx, customer) };
    });
  }

  update(actor: string, id: number, input: unknown): Promise<CustomerAccountDto> {
    const request = parse(updateRequest, input);
    return this.#change(actor, id, (customer) => customer.update(request));
  }

  setActive(actor: string, id: number, isActive: boolean): Promise<CustomerAccountDto> {
    return this.#change(actor, id, (customer) => customer.setActive(isActive));
  }

  /** Every invoice, payment and credit note in a period with the running balance, and the age of the debt at its end. */
  statement(id: number, input: unknown): StatementDto {
    const request = parse(periodQuery, input);
    return this.#uow.read((tx) => {
      const customer = found(tx.customers.get(id), "Customer", id);
      const period = periodOf(request, tx.now);
      const invoices = tx.invoices.issuedUpTo(id, period.to).map((invoice) => invoice.state);
      const credits = tx.credits.postedUpTo(id, period.to).map((credit) => credit.state);
      const statement = buildStatement(ledgerEntries(invoices, credits), period.from, period.to);
      const aged = ageDebt(tx.invoices.openOn(period.to, id).get(id) ?? [], period.to);
      return { customerId: id, customerCode: customer.code, ...period, ...statement, aged };
    });
  }

  /** How fast a customer paid the invoices that were settled in a period. */
  paymentRecord(id: number, input: unknown): PaymentRecordDto {
    const request = parse(periodQuery, input);
    return this.#uow.read((tx) => {
      const customer = found(tx.customers.get(id), "Customer", id);
      const period = periodOf(request, tx.now);
      const invoices = tx.invoices.issuedUpTo(id, period.to).filter((invoice) => invoice.outstanding === 0);
      return { customerId: id, customerCode: customer.code, ...period, ...paymentRecord(invoices, period.from, period.to) };
    });
  }

  /** What every customer owed at the end of a day, by how overdue it was. */
  agedDebt(input: unknown): AgedDebtDto {
    const { asOf, ...page } = parse(agedQuery, input);
    return this.#uow.read((tx) => {
      const date = asOf ?? dateOf(tx.now);
      const open = tx.invoices.openOn(date);
      const onAccount = tx.credits.onAccount(date);
      const owing = tx.customers
        .all()
        .filter((customer) => open.has(customer.id) || (onAccount.get(customer.id) ?? 0) > 0)
        .map((customer) => ({
          ...refTo(customer),
          ...ageDebt(open.get(customer.id) ?? [], date),
          onAccount: onAccount.get(customer.id) ?? 0,
        }));
      owing.sort((a, b) => b.total - a.total);
      return { asOf: date, totals: addAged(owing), customers: pageOf(owing, page) };
    });
  }

  /** Customers by how much of their credit limit is in use. */
  exposure(input: unknown): Paged<ExposureDto> {
    const { minUsed = 0, ...page } = parse(exposureQuery, input);
    return this.#uow.read((tx) => {
      const customers = tx.customers.all().filter((customer) => customer.state.isActive);
      const accounts = accountsOf(tx, customers);
      const exposures = customers.flatMap((customer): ExposureDto[] => {
        const account = accounts.get(customer.id);
        return account ? [{ ...refTo(customer), ...account, used: usedOf(account) }] : [];
      });
      return pageOf(
        exposures.filter((exposure) => exposure.used >= minUsed).sort((a, b) => b.used - a.used),
        page,
      );
    });
  }

  /** The daily review: finds accounts that became overdue and moves reminders along. Running it again changes nothing. */
  review(actor: string): Promise<ReviewDto> {
    return this.#uow.write(actor, (tx) => {
      const customers = tx.customers.all();
      const accounts = accountsOf(tx, customers);
      const stages = customers.flatMap((customer) => {
        const { overdue } = accounts.get(customer.id) ?? { overdue: { amount: 0, days: 0 } };
        const from = customer.state.reminderStage;
        customer.review(overdue, tx.now);
        customer.remind(overdue, tx.now);
        const to = customer.state.reminderStage;
        return from === to ? [] : [{ customerId: customer.id, customerCode: customer.code, from, to }];
      });
      const overdue = customers.filter((customer) => customer.state.isOverdue).length;
      return { date: dateOf(tx.now), customers: customers.length, overdue, stages };
    });
  }

  #change(actor: string, id: number, change: (customer: Customer) => void): Promise<CustomerAccountDto> {
    return this.#uow.write(actor, (tx) => {
      const customer = found(tx.customers.get(id), "Customer", id);
      change(customer);
      return { ...customerDto(customer), account: accountOf(tx, customer) };
    });
  }
}

function usedOf({ exposure, creditLimit }: Account): number {
  return creditLimit > 0 ? Math.round((100 * exposure) / creditLimit) : exposure > 0 ? 1_000 : 0;
}

function refTo(customer: Customer): CustomerRef {
  return { customerId: customer.id, customerCode: customer.code, customerName: customer.state.name };
}

function customerDto(customer: Customer): CustomerDto {
  const { version: _version, ...state } = customer.state;
  return { ...state, id: customer.id };
}
