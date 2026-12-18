-- The in-app assistant (owner review pending). ADDITIVE ONLY: nine new tables,
-- all prefixed assistant_. No existing table, column, default or constraint is changed.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
CREATE TABLE `assistant_consent_flags` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`kind` enum('marketing','survey_contact','outreach') NOT NULL,
	`granted` boolean NOT NULL,
	`source` enum('signup','settings','assistant','survey','distress','complaint','admin') NOT NULL,
	`app` enum('instant_doctor','mama_cares','web'),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_consent_flags_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_conversations` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`app` enum('instant_doctor','mama_cares','web') NOT NULL,
	`status` enum('open','handoff','closed') NOT NULL DEFAULT 'open',
	`mode` enum('ai','staff') NOT NULL DEFAULT 'ai',
	`started_by` enum('user','assistant') NOT NULL DEFAULT 'user',
	`assigned_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`tokens_used` int NOT NULL DEFAULT 0,
	`last_message_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_conversations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_feedback_reports` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`app` enum('instant_doctor','mama_cares','web') NOT NULL,
	`source` enum('survey','onboarding','assistant') NOT NULL,
	`status` enum('submitted','dismissed') NOT NULL,
	`reasons` json,
	`comment` varchar(2000),
	`contact_consent` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_feedback_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_handoffs` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`conversation_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`reason` enum('user_request','unresolved','distress','emergency','complaint') NOT NULL,
	`note` varchar(500),
	`status` enum('open','assigned','resolved') NOT NULL DEFAULT 'open',
	`assigned_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`assigned_at` datetime(3),
	`first_response_at` datetime(3),
	`resolved_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_handoffs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_knowledge_articles` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`slug` varchar(120) NOT NULL,
	`scope` enum('instant_doctor','mama_cares','all') NOT NULL DEFAULT 'all',
	`title` varchar(200) NOT NULL,
	`body` text NOT NULL,
	`keywords` json,
	`version` int NOT NULL DEFAULT 1,
	`status` enum('draft','published','unpublished') NOT NULL DEFAULT 'draft',
	`reviewer_name` varchar(120),
	`reviewed_at` datetime(3),
	`published_at` datetime(3),
	`updated_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_knowledge_articles_id` PRIMARY KEY(`id`),
	CONSTRAINT `assistant_kb_slug_uq` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `assistant_messages` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`conversation_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`role` enum('user','assistant','staff') NOT NULL,
	`ai_generated` boolean NOT NULL DEFAULT false,
	`kind` enum('text','answer','emergency','health_refusal','handoff','fallback','limit','greeting','offer','opt_out') NOT NULL DEFAULT 'text',
	`body` text NOT NULL,
	`citations` json,
	`actions` json,
	`staff_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`read_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_messages_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_outreach_events` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`app` enum('instant_doctor','mama_cares','web') NOT NULL,
	`channel` enum('in_app','push') NOT NULL,
	`status` enum('sent','replied','opted_out','complained') NOT NULL DEFAULT 'sent',
	`conversation_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`replied_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_outreach_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `assistant_sales_events` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`app` enum('instant_doctor','mama_cares','web') NOT NULL,
	`offer_key` varchar(64) NOT NULL,
	`event` enum('shown','accepted','declined','purchased') NOT NULL,
	`amount` decimal(14,2),
	`currency` varchar(3),
	`payment_reference` varchar(64),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_sales_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `assistant_sales_payment_uq` UNIQUE(`payment_reference`)
);
--> statement-breakpoint
CREATE TABLE `assistant_token_usage` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`conversation_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`app` enum('instant_doctor','mama_cares','web') NOT NULL,
	`feature` enum('support','onboarding','sales','outreach','feedback') NOT NULL,
	`provider` varchar(32) NOT NULL,
	`model` varchar(64) NOT NULL,
	`input_tokens` int NOT NULL DEFAULT 0,
	`output_tokens` int NOT NULL DEFAULT 0,
	`cache_read_tokens` int NOT NULL DEFAULT 0,
	`cache_write_tokens` int NOT NULL DEFAULT 0,
	`cost_usd` decimal(12,6) NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `assistant_token_usage_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `assistant_consent_flags` ADD CONSTRAINT `assistant_consent_flags_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_conversations` ADD CONSTRAINT `assistant_conversations_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_conversations` ADD CONSTRAINT `assistant_conversations_assigned_admin_id_admins_id_fk` FOREIGN KEY (`assigned_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_feedback_reports` ADD CONSTRAINT `assistant_feedback_reports_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_handoffs` ADD CONSTRAINT `assistant_handoffs_conversation_id_assistant_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `assistant_conversations`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_handoffs` ADD CONSTRAINT `assistant_handoffs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_handoffs` ADD CONSTRAINT `assistant_handoffs_assigned_admin_id_admins_id_fk` FOREIGN KEY (`assigned_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_knowledge_articles` ADD CONSTRAINT `assistant_knowledge_articles_updated_by_admin_id_admins_id_fk` FOREIGN KEY (`updated_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_messages` ADD CONSTRAINT `assistant_messages_conversation_id_assistant_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `assistant_conversations`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_messages` ADD CONSTRAINT `assistant_messages_staff_admin_id_admins_id_fk` FOREIGN KEY (`staff_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_outreach_events` ADD CONSTRAINT `assistant_outreach_events_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_outreach_events` ADD CONSTRAINT `assistant_outreach_conversation_fk` FOREIGN KEY (`conversation_id`) REFERENCES `assistant_conversations`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_sales_events` ADD CONSTRAINT `assistant_sales_events_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_token_usage` ADD CONSTRAINT `assistant_usage_conversation_fk` FOREIGN KEY (`conversation_id`) REFERENCES `assistant_conversations`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `assistant_token_usage` ADD CONSTRAINT `assistant_token_usage_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `assistant_consent_user_idx` ON `assistant_consent_flags` (`user_id`,`kind`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_conversations_user_idx` ON `assistant_conversations` (`user_id`,`app`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_conversations_status_idx` ON `assistant_conversations` (`status`,`last_message_at`);
--> statement-breakpoint
CREATE INDEX `assistant_feedback_user_idx` ON `assistant_feedback_reports` (`user_id`,`app`,`source`);
--> statement-breakpoint
CREATE INDEX `assistant_feedback_created_idx` ON `assistant_feedback_reports` (`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_handoffs_status_idx` ON `assistant_handoffs` (`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_handoffs_conversation_idx` ON `assistant_handoffs` (`conversation_id`);
--> statement-breakpoint
CREATE INDEX `assistant_kb_status_idx` ON `assistant_knowledge_articles` (`status`,`scope`);
--> statement-breakpoint
CREATE INDEX `assistant_messages_conversation_idx` ON `assistant_messages` (`conversation_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_outreach_user_idx` ON `assistant_outreach_events` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_outreach_created_idx` ON `assistant_outreach_events` (`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_sales_user_idx` ON `assistant_sales_events` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_sales_offer_idx` ON `assistant_sales_events` (`offer_key`,`event`,`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_usage_created_idx` ON `assistant_token_usage` (`created_at`);
--> statement-breakpoint
CREATE INDEX `assistant_usage_feature_idx` ON `assistant_token_usage` (`feature`,`created_at`);
