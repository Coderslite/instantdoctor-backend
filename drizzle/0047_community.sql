-- Mama Cares community (owner review pending).
-- ADDITIVE ONLY: 26 new tables, all prefixed community_. No existing table, column or row is changed.
-- Foreign keys point at users and admins; deleting those rows behaves as before.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
CREATE TABLE `community_accepted_rules` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`version` varchar(20) NOT NULL,
	`accepted_at` datetime(3) NOT NULL,
	CONSTRAINT `community_accepted_rules_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_accepted_rules_uq` UNIQUE(`user_id`,`version`)
);
--> statement-breakpoint
CREATE TABLE `community_appeals` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`suspension_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`body` varchar(2000) NOT NULL,
	`status` enum('open','upheld','overturned') NOT NULL DEFAULT 'open',
	`reviewer_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`review_reason` varchar(1000),
	`decided_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_appeals_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_appeals_suspension_uq` UNIQUE(`suspension_id`)
);
--> statement-breakpoint
CREATE TABLE `community_audit_log` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`admin_name` varchar(128) NOT NULL,
	`action` varchar(60) NOT NULL,
	`target_type` varchar(30),
	`target_id` varchar(64),
	`reason` varchar(1000),
	`details` json,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_audit_log_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_blocks` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`blocked_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_blocks_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_blocks_uq` UNIQUE(`user_id`,`blocked_user_id`)
);
--> statement-breakpoint
CREATE TABLE `community_doctor_sessions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`title` varchar(150) NOT NULL,
	`description` varchar(1000) NOT NULL DEFAULT '',
	`starts_at` datetime(3) NOT NULL,
	`ends_at` datetime(3) NOT NULL,
	`status` enum('scheduled','cancelled','ended') NOT NULL DEFAULT 'scheduled',
	`reminder_sent_at` datetime(3),
	`created_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_doctor_sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_escalations` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`kind` enum('clinical','legal') NOT NULL,
	`target_type` enum('post','reply','question','user') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`contact_name` varchar(150),
	`note` varchar(1000) NOT NULL,
	`status` enum('open','closed') NOT NULL DEFAULT 'open',
	`outcome` varchar(1000),
	`created_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`closed_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_escalations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_group_invites` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`status` enum('pending','accepted','revoked') NOT NULL DEFAULT 'pending',
	`invited_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_group_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_invites_uq` UNIQUE(`group_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `community_group_memberships` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`status` enum('active','requested','left','removed','declined') NOT NULL,
	`muted_at` datetime(3),
	`joined_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_group_memberships_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_memberships_uq` UNIQUE(`group_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `community_group_moderators` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_group_moderators_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_group_moderators_uq` UNIQUE(`group_id`,`admin_id`)
);
--> statement-breakpoint
CREATE TABLE `community_groups` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`slug` varchar(80) NOT NULL,
	`kind` enum('general','due_month','city','first_time','twins','postpartum','topic') NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` varchar(500) NOT NULL DEFAULT '',
	`rules` text,
	`visibility` enum('public','invite_only') NOT NULL DEFAULT 'public',
	`due_month` varchar(7),
	`city` varchar(80),
	`size_limit` int,
	`status` enum('active','archived') NOT NULL DEFAULT 'active',
	`created_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_groups_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_groups_slug_uq` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `community_moderation_actions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`action` enum('hide','restore','dismiss','warn','remove_from_group','suspend','lift_suspension','escalate_clinical','escalate_legal') NOT NULL,
	`target_type` enum('post','reply','question','user') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`target_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`reason` varchar(1000) NOT NULL,
	`details` json,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_moderation_actions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_moderator_roster` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`starts_at` datetime(3) NOT NULL,
	`ends_at` datetime(3) NOT NULL,
	`created_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_moderator_roster_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_notices` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`kind` enum('reply','moderation','appeal','session','membership') NOT NULL,
	`title` varchar(150) NOT NULL,
	`body` varchar(1200) NOT NULL,
	`post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`session_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`read_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_notices_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_phone_verifications` (
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`verified_phone` varchar(20),
	`verified_at` datetime(3),
	`pending_phone` varchar(20),
	`code_hash` varchar(64),
	`code_expires_at` datetime(3),
	`attempts` int NOT NULL DEFAULT 0,
	`last_sent_at` datetime(3),
	`sent_today` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_phone_verifications_user_id` PRIMARY KEY(`user_id`),
	CONSTRAINT `community_phone_verified_uq` UNIQUE(`verified_phone`)
);
--> statement-breakpoint
CREATE TABLE `community_poll_options` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`poll_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`label` varchar(80) NOT NULL,
	`sort_order` int NOT NULL,
	CONSTRAINT `community_poll_options_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_poll_votes` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`poll_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`option_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_poll_votes_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_poll_votes_uq` UNIQUE(`poll_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `community_polls` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`topic` varchar(40) NOT NULL,
	`closes_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_polls_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_polls_post_uq` UNIQUE(`post_id`)
);
--> statement-breakpoint
CREATE TABLE `community_posts` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`author_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`author_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`kind` enum('member','poll','milestone','staff_thread','session') NOT NULL DEFAULT 'member',
	`title` varchar(150) NOT NULL,
	`body` text NOT NULL,
	`status` enum('visible','held','hidden','deleted') NOT NULL,
	`flags` json NOT NULL,
	`is_emergency` boolean NOT NULL DEFAULT false,
	`is_weekly` boolean NOT NULL DEFAULT false,
	`milestone_week` int,
	`session_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`pinned_at` datetime(3),
	`score` int NOT NULL DEFAULT 0,
	`me_too_count` int NOT NULL DEFAULT 0,
	`reply_count` int NOT NULL DEFAULT 0,
	`last_activity_at` datetime(3) NOT NULL,
	`edited_at` datetime(3),
	`deleted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_posts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_profiles` (
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`member_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`display_name` varchar(40) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_profiles_user_id` PRIMARY KEY(`user_id`),
	CONSTRAINT `community_profiles_member_uq` UNIQUE(`member_id`)
);
--> statement-breakpoint
CREATE TABLE `community_reactions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`kind` enum('me_too') NOT NULL DEFAULT 'me_too',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_reactions_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_reactions_uq` UNIQUE(`post_id`,`user_id`,`kind`)
);
--> statement-breakpoint
CREATE TABLE `community_replies` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`parent_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`depth` int NOT NULL DEFAULT 1,
	`author_kind` enum('member','doctor','staff') NOT NULL DEFAULT 'member',
	`author_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`author_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`on_behalf_of_doctor_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`question_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`body` text NOT NULL,
	`status` enum('visible','held','hidden','deleted') NOT NULL,
	`flags` json NOT NULL,
	`is_emergency` boolean NOT NULL DEFAULT false,
	`score` int NOT NULL DEFAULT 0,
	`pinned_at` datetime(3),
	`edited_at` datetime(3),
	`deleted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_replies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_reports` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`source` enum('member','system') NOT NULL,
	`reporter_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`target_type` enum('post','reply','question','user') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`target_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`group_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`reason` varchar(40) NOT NULL,
	`note` varchar(1000),
	`is_urgent` boolean NOT NULL DEFAULT false,
	`due_at` datetime(3) NOT NULL,
	`status` enum('open','resolved') NOT NULL DEFAULT 'open',
	`resolved_by_action_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`resolved_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_session_questions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`session_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`body` varchar(1000) NOT NULL,
	`status` enum('pending','approved','rejected','withdrawn') NOT NULL DEFAULT 'pending',
	`flags` json NOT NULL,
	`is_emergency` boolean NOT NULL DEFAULT false,
	`reviewed_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`review_reason` varchar(500),
	`reviewed_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_session_questions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_staff` (
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`role` enum('moderator','lead') NOT NULL,
	`granted_by_admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_staff_admin_id` PRIMARY KEY(`admin_id`)
);
--> statement-breakpoint
CREATE TABLE `community_suspensions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`admin_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`reason` varchar(1000) NOT NULL,
	`ends_at` datetime(3),
	`lifted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_suspensions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `community_votes` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`target_type` enum('post','reply') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`value` int NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_votes_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_votes_uq` UNIQUE(`user_id`,`target_type`,`target_id`)
);
--> statement-breakpoint
ALTER TABLE `community_accepted_rules` ADD CONSTRAINT `cm_accepted_rules_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_appeals` ADD CONSTRAINT `cm_appeals_suspension_id_fk` FOREIGN KEY (`suspension_id`) REFERENCES `community_suspensions`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_appeals` ADD CONSTRAINT `cm_appeals_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_appeals` ADD CONSTRAINT `cm_appeals_reviewer_admin_id_fk` FOREIGN KEY (`reviewer_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_audit_log` ADD CONSTRAINT `cm_audit_log_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_blocks` ADD CONSTRAINT `cm_blocks_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_blocks` ADD CONSTRAINT `cm_blocks_blocked_user_id_fk` FOREIGN KEY (`blocked_user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_doctor_sessions` ADD CONSTRAINT `cm_doctor_sessions_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_doctor_sessions` ADD CONSTRAINT `cm_doctor_sessions_doctor_id_fk` FOREIGN KEY (`doctor_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_doctor_sessions` ADD CONSTRAINT `cm_doctor_sessions_created_by_admin_id_fk` FOREIGN KEY (`created_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_escalations` ADD CONSTRAINT `cm_escalations_doctor_id_fk` FOREIGN KEY (`doctor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_escalations` ADD CONSTRAINT `cm_escalations_created_by_admin_id_fk` FOREIGN KEY (`created_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_invites` ADD CONSTRAINT `cm_group_invites_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_invites` ADD CONSTRAINT `cm_group_invites_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_invites` ADD CONSTRAINT `cm_group_invites_invited_by_admin_id_fk` FOREIGN KEY (`invited_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_memberships` ADD CONSTRAINT `cm_group_memberships_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_memberships` ADD CONSTRAINT `cm_group_memberships_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_moderators` ADD CONSTRAINT `cm_group_moderators_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_group_moderators` ADD CONSTRAINT `cm_group_moderators_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_groups` ADD CONSTRAINT `cm_groups_created_by_admin_id_fk` FOREIGN KEY (`created_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_moderation_actions` ADD CONSTRAINT `cm_moderation_actions_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_moderation_actions` ADD CONSTRAINT `cm_moderation_actions_target_user_id_fk` FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_moderation_actions` ADD CONSTRAINT `cm_moderation_actions_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_moderator_roster` ADD CONSTRAINT `cm_moderator_roster_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_moderator_roster` ADD CONSTRAINT `cm_moderator_roster_created_by_admin_id_fk` FOREIGN KEY (`created_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_notices` ADD CONSTRAINT `cm_notices_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_phone_verifications` ADD CONSTRAINT `cm_phone_verifications_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_poll_options` ADD CONSTRAINT `cm_poll_options_poll_id_fk` FOREIGN KEY (`poll_id`) REFERENCES `community_polls`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_poll_votes` ADD CONSTRAINT `cm_poll_votes_poll_id_fk` FOREIGN KEY (`poll_id`) REFERENCES `community_polls`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_poll_votes` ADD CONSTRAINT `cm_poll_votes_option_id_fk` FOREIGN KEY (`option_id`) REFERENCES `community_poll_options`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_poll_votes` ADD CONSTRAINT `cm_poll_votes_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_polls` ADD CONSTRAINT `cm_polls_post_id_fk` FOREIGN KEY (`post_id`) REFERENCES `community_posts`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_posts` ADD CONSTRAINT `cm_posts_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_posts` ADD CONSTRAINT `cm_posts_author_user_id_fk` FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_posts` ADD CONSTRAINT `cm_posts_author_admin_id_fk` FOREIGN KEY (`author_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_posts` ADD CONSTRAINT `cm_posts_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `community_doctor_sessions`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_profiles` ADD CONSTRAINT `cm_profiles_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_reactions` ADD CONSTRAINT `cm_reactions_post_id_fk` FOREIGN KEY (`post_id`) REFERENCES `community_posts`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_reactions` ADD CONSTRAINT `cm_reactions_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_replies` ADD CONSTRAINT `cm_replies_post_id_fk` FOREIGN KEY (`post_id`) REFERENCES `community_posts`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_replies` ADD CONSTRAINT `cm_replies_author_user_id_fk` FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_replies` ADD CONSTRAINT `cm_replies_author_admin_id_fk` FOREIGN KEY (`author_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_replies` ADD CONSTRAINT `cm_replies_on_behalf_of_doctor_id_fk` FOREIGN KEY (`on_behalf_of_doctor_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_reports` ADD CONSTRAINT `cm_reports_reporter_user_id_fk` FOREIGN KEY (`reporter_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_reports` ADD CONSTRAINT `cm_reports_target_user_id_fk` FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_reports` ADD CONSTRAINT `cm_reports_group_id_fk` FOREIGN KEY (`group_id`) REFERENCES `community_groups`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_session_questions` ADD CONSTRAINT `cm_session_questions_session_id_fk` FOREIGN KEY (`session_id`) REFERENCES `community_doctor_sessions`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_session_questions` ADD CONSTRAINT `cm_session_questions_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_session_questions` ADD CONSTRAINT `cm_session_questions_reviewed_by_admin_id_fk` FOREIGN KEY (`reviewed_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_staff` ADD CONSTRAINT `cm_staff_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_staff` ADD CONSTRAINT `cm_staff_granted_by_admin_id_fk` FOREIGN KEY (`granted_by_admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_suspensions` ADD CONSTRAINT `cm_suspensions_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_suspensions` ADD CONSTRAINT `cm_suspensions_admin_id_fk` FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_votes` ADD CONSTRAINT `cm_votes_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `community_appeals_status_idx` ON `community_appeals` (`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_audit_time_idx` ON `community_audit_log` (`created_at`);
--> statement-breakpoint
CREATE INDEX `community_audit_admin_idx` ON `community_audit_log` (`admin_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_audit_action_idx` ON `community_audit_log` (`action`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_blocks_blocked_idx` ON `community_blocks` (`blocked_user_id`);
--> statement-breakpoint
CREATE INDEX `community_sessions_group_idx` ON `community_doctor_sessions` (`group_id`,`starts_at`);
--> statement-breakpoint
CREATE INDEX `community_sessions_status_idx` ON `community_doctor_sessions` (`status`,`starts_at`);
--> statement-breakpoint
CREATE INDEX `community_escalations_status_idx` ON `community_escalations` (`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_escalations_doctor_idx` ON `community_escalations` (`doctor_id`,`status`);
--> statement-breakpoint
CREATE INDEX `community_memberships_user_idx` ON `community_group_memberships` (`user_id`,`status`);
--> statement-breakpoint
CREATE INDEX `community_groups_status_idx` ON `community_groups` (`status`,`kind`);
--> statement-breakpoint
CREATE INDEX `community_actions_target_idx` ON `community_moderation_actions` (`target_type`,`target_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_actions_user_idx` ON `community_moderation_actions` (`target_user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_roster_time_idx` ON `community_moderator_roster` (`starts_at`,`ends_at`);
--> statement-breakpoint
CREATE INDEX `community_notices_user_idx` ON `community_notices` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_poll_options_idx` ON `community_poll_options` (`poll_id`,`sort_order`);
--> statement-breakpoint
CREATE INDEX `community_posts_active_idx` ON `community_posts` (`group_id`,`status`,`last_activity_at`);
--> statement-breakpoint
CREATE INDEX `community_posts_new_idx` ON `community_posts` (`group_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_posts_top_idx` ON `community_posts` (`group_id`,`status`,`score`);
--> statement-breakpoint
CREATE INDEX `community_posts_author_idx` ON `community_posts` (`author_user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_replies_post_idx` ON `community_replies` (`post_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_replies_author_idx` ON `community_replies` (`author_user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_reports_queue_idx` ON `community_reports` (`status`,`is_urgent`,`due_at`);
--> statement-breakpoint
CREATE INDEX `community_reports_target_idx` ON `community_reports` (`target_type`,`target_id`,`status`);
--> statement-breakpoint
CREATE INDEX `community_reports_reporter_idx` ON `community_reports` (`reporter_user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_questions_session_idx` ON `community_session_questions` (`session_id`,`status`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_questions_user_idx` ON `community_session_questions` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE INDEX `community_suspensions_user_idx` ON `community_suspensions` (`user_id`,`lifted_at`,`ends_at`);
--> statement-breakpoint
CREATE INDEX `community_votes_target_idx` ON `community_votes` (`target_type`,`target_id`);
