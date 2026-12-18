-- Mama Cares MVP (owner-approved 2026-12-17). ADDITIVE ONLY except one owner-approved
-- change: payments.purpose gains the value 'maternal_subscription', appended LAST so every
-- existing value and row is unchanged (MySQL applies an appended ENUM value in place).
-- Everything else: new tables and new nullable columns. Nothing dropped, renamed or re-defaulted.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
ALTER TABLE `maternal_pregnancies` ADD `baby_nickname` varchar(60);
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `birth_facility` varchar(200);
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `emergency_contacts` json;
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `conditions` json;
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `pregnancy_history` varchar(1000);
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `birth_prep` json;
--> statement-breakpoint
ALTER TABLE `maternal_pregnancies` ADD `preferences` json;
--> statement-breakpoint
ALTER TABLE `appointments` ADD `maternal_subscription_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin;
--> statement-breakpoint
ALTER TABLE `payments` MODIFY COLUMN `purpose` enum('appointment','order_checkout','lab_result','wallet_topup','family_subscription','maternal_subscription') NOT NULL;
--> statement-breakpoint
CREATE TABLE `maternal_symptoms` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`mood` enum('great','good','okay','low','anxious') NOT NULL,
	`severity` enum('none','mild','moderate','severe') NOT NULL,
	`symptoms` json NOT NULL,
	`notes` varchar(1000),
	`logged_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_symptoms_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_symptoms_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_symptoms_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_symptoms_pregnancy_idx` ON `maternal_symptoms` (`pregnancy_id`,`logged_at`);
--> statement-breakpoint
CREATE TABLE `maternal_messages` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`sender_kind` enum('patient','doctor','staff') NOT NULL,
	`sender_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`sender_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`body` text,
	`file_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`read_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_messages_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_messages_sender_user_id_users_id_fk` FOREIGN KEY (`sender_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action,
	CONSTRAINT `maternal_messages_sender_admin_id_admins_id_fk` FOREIGN KEY (`sender_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_messages_pregnancy_idx` ON `maternal_messages` (`pregnancy_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `maternal_subscriptions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`status` enum('trialing','active','cancelled','expired') NOT NULL,
	`trial_started_at` datetime(3),
	`trial_ends_at` datetime(3),
	`current_period_start` datetime(3),
	`current_period_end` datetime(3),
	`cancelled_at` datetime(3),
	`calls_used_in_period` int NOT NULL DEFAULT 0,
	`granted_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_subscriptions_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_subscriptions_user_uq` UNIQUE(`user_id`),
	CONSTRAINT `maternal_subscriptions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_subscriptions_granted_by_admin_id_admins_id_fk` FOREIGN KEY (`granted_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_subscriptions_status_idx` ON `maternal_subscriptions` (`status`,`current_period_end`);
