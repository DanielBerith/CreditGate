CREATE TABLE `allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`credit_id` integer NOT NULL,
	`invoice_id` integer NOT NULL,
	`amount` real NOT NULL,
	`date` text NOT NULL,
	FOREIGN KEY (`credit_id`) REFERENCES `credits`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_allocations_credit` ON `allocations` (`credit_id`);--> statement-breakpoint
CREATE INDEX `ix_allocations_invoice_date` ON `allocations` (`invoice_id`,`date`);--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	`changes` text NOT NULL,
	`actor` text NOT NULL,
	`occurred_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_audit_entries_entity` ON `audit_entries` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `ix_audit_entries_occurred_at` ON `audit_entries` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `credits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`customer_id` integer NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`amount` real NOT NULL,
	`reference` text NOT NULL,
	`status` text NOT NULL,
	`reversed_on` text,
	`reversal_reason` text,
	`posted_by` text NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_credits_customer_date` ON `credits` (`customer_id`,`date`);--> statement-breakpoint
CREATE TABLE `customers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`credit_limit` real NOT NULL,
	`terms_days` integer NOT NULL,
	`overdue_days_allowed` integer NOT NULL,
	`is_overdue` integer NOT NULL,
	`reminder_stage` text NOT NULL,
	`stage_changed_on` text,
	`is_active` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_customers_code` ON `customers` (`code`);--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`number` text NOT NULL,
	`customer_id` integer NOT NULL,
	`order_id` integer,
	`issued_on` text NOT NULL,
	`due_on` text NOT NULL,
	`amount` real NOT NULL,
	`paid` real NOT NULL,
	`last_paid_on` text,
	`reopened_on` text,
	`reference` text,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`order_id`) REFERENCES `sales_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_invoices_number` ON `invoices` (`number`);--> statement-breakpoint
CREATE INDEX `ix_invoices_customer_issued` ON `invoices` (`customer_id`,`issued_on`);--> statement-breakpoint
CREATE TABLE `sales_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`number` text NOT NULL,
	`customer_id` integer NOT NULL,
	`amount` real NOT NULL,
	`reference` text,
	`status` text NOT NULL,
	`hold_reasons` text NOT NULL,
	`release_reason` text,
	`released_by` text,
	`placed_on` text NOT NULL,
	`placed_by` text NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_sales_orders_number` ON `sales_orders` (`number`);--> statement-breakpoint
CREATE INDEX `ix_sales_orders_customer_status` ON `sales_orders` (`customer_id`,`status`);