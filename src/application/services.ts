import { AuditService } from "./audit/audit-service.js";
import { CustomerService } from "./customers/customer-service.js";
import { LedgerService } from "./ledger/ledger-service.js";
import { OrderService } from "./orders/order-service.js";
import type { AppUnitOfWork, Repositories } from "./repositories.js";

export interface Services {
  customers: CustomerService;
  ledger: LedgerService;
  orders: OrderService;
  audit: AuditService<Repositories>;
}

export function createServices(uow: AppUnitOfWork): Services {
  return {
    customers: new CustomerService(uow),
    ledger: new LedgerService(uow),
    orders: new OrderService(uow),
    audit: new AuditService(uow),
  };
}
