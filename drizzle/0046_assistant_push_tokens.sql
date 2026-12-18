-- Push tokens for apps that must not share users.fcm_token (owner review pending).
-- ADDITIVE ONLY: one new table. users.fcm_token stays the Instant Doctor app's token and is
-- never written from here, so the live app's appointment, order and payment pushes are untouched.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
CREATE TABLE `app_push_tokens` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`app` enum('instant_doctor','mama_cares') NOT NULL,
	`token` varchar(512) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`platform` enum('android','ios','web') NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `app_push_tokens_id` PRIMARY KEY(`id`),
	CONSTRAINT `app_push_tokens_token_uq` UNIQUE(`token`)
);
--> statement-breakpoint
ALTER TABLE `app_push_tokens` ADD CONSTRAINT `app_push_tokens_user_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `app_push_tokens_user_idx` ON `app_push_tokens` (`user_id`,`app`);
