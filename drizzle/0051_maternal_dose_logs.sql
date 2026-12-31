-- BumpCare medicine dose log (owner review pending).
-- ADDITIVE ONLY: 1 new table, maternal_dose_logs. No existing table, column or row is changed.
-- prescription_item_id has no foreign key, so prescription_items and its deletes behave as before.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
CREATE TABLE `maternal_dose_logs` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`prescription_item_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`medicine_name` varchar(255) NOT NULL,
	`taken_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_dose_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `maternal_dose_logs` ADD CONSTRAINT `maternal_dose_logs_pregnancy_id_maternal_pregnancies_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `maternal_dose_logs` ADD CONSTRAINT `maternal_dose_logs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `maternal_dose_logs_pregnancy_idx` ON `maternal_dose_logs` (`pregnancy_id`,`taken_at`);
--> statement-breakpoint
CREATE INDEX `maternal_dose_logs_item_idx` ON `maternal_dose_logs` (`prescription_item_id`,`taken_at`);
