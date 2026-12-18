-- Mama Cares (maternal care). ADDITIVE ONLY: new tables, one new nullable column, new indexes.
-- No existing column is dropped, renamed, retyped, re-defaulted or made NOT NULL.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
ALTER TABLE `appointment_packages` ADD `programme` varchar(32);
--> statement-breakpoint
CREATE TABLE `maternal_pregnancies` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`status` enum('active','postpartum','closed') NOT NULL DEFAULT 'active',
	`lmp_date` date,
	`due_date` date,
	`parity` int,
	`blood_group` varchar(8),
	`is_high_risk` boolean NOT NULL DEFAULT false,
	`high_risk_note` varchar(500),
	`high_risk_set_by_doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`high_risk_set_at` datetime(3),
	`assigned_doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`delivery_date` date,
	`delivery_notes` varchar(1000),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_pregnancies_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_pregnancies_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_pregnancies_high_risk_set_by_doctor_id_users_id_fk` FOREIGN KEY (`high_risk_set_by_doctor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action,
	CONSTRAINT `maternal_pregnancies_assigned_doctor_id_users_id_fk` FOREIGN KEY (`assigned_doctor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_pregnancies_user_idx` ON `maternal_pregnancies` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `maternal_pregnancies_doctor_idx` ON `maternal_pregnancies` (`assigned_doctor_id`);
--> statement-breakpoint
CREATE TABLE `maternal_visits` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`phase` enum('antenatal','postpartum') NOT NULL,
	`kind` varchar(40) NOT NULL,
	`label` varchar(120) NOT NULL,
	`week_of_pregnancy` int,
	`due_date` date NOT NULL,
	`status` enum('upcoming','completed','missed','cancelled') NOT NULL DEFAULT 'upcoming',
	`completed_at` datetime(3),
	`notes` varchar(1000),
	`appointment_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_visits_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_visits_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_visits_appointment_id_appointments_id_fk` FOREIGN KEY (`appointment_id`) REFERENCES `appointments`(`id`) ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_visits_pregnancy_idx` ON `maternal_visits` (`pregnancy_id`,`due_date`);
--> statement-breakpoint
CREATE TABLE `maternal_vitals` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`systolic` int,
	`diastolic` int,
	`weight_kg` decimal(5,2),
	`glucose_mmol` decimal(4,1),
	`fetal_movements` int,
	`fetal_movement_minutes` int,
	`measured_at` datetime(3) NOT NULL,
	`note` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_vitals_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_vitals_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_vitals_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_vitals_pregnancy_measured_idx` ON `maternal_vitals` (`pregnancy_id`,`measured_at`);
--> statement-breakpoint
CREATE TABLE `maternal_alerts` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`vital_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`source` enum('vital','red_flag') NOT NULL,
	`kind` varchar(40) NOT NULL,
	`severity` enum('urgent','attention') NOT NULL,
	`message` varchar(500) NOT NULL,
	`details` json NOT NULL,
	`assigned_doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`status` enum('open','acknowledged','escalated','resolved') NOT NULL DEFAULT 'open',
	`acknowledged_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`acknowledged_at` datetime(3),
	`escalated_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`escalated_at` datetime(3),
	`resolved_at` datetime(3),
	`admin_note` varchar(1000),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_alerts_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_alerts_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_alerts_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action,
	CONSTRAINT `maternal_alerts_vital_id_maternal_vitals_id_fk` FOREIGN KEY (`vital_id`) REFERENCES `maternal_vitals`(`id`) ON DELETE set null ON UPDATE no action,
	CONSTRAINT `maternal_alerts_assigned_doctor_id_users_id_fk` FOREIGN KEY (`assigned_doctor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action,
	CONSTRAINT `maternal_alerts_acknowledged_by_admin_id_admins_id_fk` FOREIGN KEY (`acknowledged_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action,
	CONSTRAINT `maternal_alerts_escalated_by_admin_id_admins_id_fk` FOREIGN KEY (`escalated_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX `maternal_alerts_queue_idx` ON `maternal_alerts` (`status`,`severity`,`created_at`);
--> statement-breakpoint
CREATE INDEX `maternal_alerts_pregnancy_idx` ON `maternal_alerts` (`pregnancy_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `maternal_alerts_doctor_idx` ON `maternal_alerts` (`assigned_doctor_id`,`status`);
--> statement-breakpoint
CREATE TABLE `maternal_content` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`kind` enum('baby_week','daily_tip') NOT NULL,
	`week` int,
	`title` varchar(200) NOT NULL,
	`body` text NOT NULL,
	`status` enum('draft','published') NOT NULL DEFAULT 'draft',
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_content_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `maternal_content_kind_idx` ON `maternal_content` (`kind`,`status`,`week`);
--> statement-breakpoint
CREATE TABLE `maternal_waitlist` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`email` varchar(191) NOT NULL,
	`name` varchar(120),
	`country` varchar(2),
	`source` varchar(60) NOT NULL DEFAULT 'website',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_waitlist_id` PRIMARY KEY(`id`),
	CONSTRAINT `maternal_waitlist_email_uq` UNIQUE(`email`)
);
