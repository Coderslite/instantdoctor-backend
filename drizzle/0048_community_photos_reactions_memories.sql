-- Mama Cares: community photos, emoji reactions, and the private memory book (owner review pending).
-- ADDITIVE ONLY: 3 new tables. No existing table, column or row is changed.
-- Foreign keys point at users and maternal_pregnancies; deleting those rows behaves as before.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
CREATE TABLE `community_media` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`target_type` enum('post','reply') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`file_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`uploader_user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`sort_order` int NOT NULL DEFAULT 0,
	`width` int,
	`height` int,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_media_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_media_file_uq` UNIQUE(`file_id`)
);
--> statement-breakpoint
CREATE TABLE `community_emoji_reactions` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`target_type` enum('post','reply') NOT NULL,
	`target_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`emoji` enum('heart','laugh','hug','pray','celebrate','wow') NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_emoji_reactions_id` PRIMARY KEY(`id`),
	CONSTRAINT `community_emoji_reactions_uq` UNIQUE(`user_id`,`target_type`,`target_id`)
);
--> statement-breakpoint
CREATE TABLE `maternal_memories` (
	`id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`pregnancy_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin,
	`about` enum('me','baby','us') NOT NULL DEFAULT 'me',
	`title` varchar(120) NOT NULL,
	`note` text,
	`week` int,
	`happened_on` date NOT NULL,
	`photo_file_ids` json NOT NULL,
	`is_favourite` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `maternal_memories_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `community_media` ADD CONSTRAINT `cm_media_uploader_user_id_fk` FOREIGN KEY (`uploader_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_emoji_reactions` ADD CONSTRAINT `cm_emoji_reactions_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `maternal_memories` ADD CONSTRAINT `maternal_memories_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `maternal_memories` ADD CONSTRAINT `maternal_memories_pregnancy_id_fk` FOREIGN KEY (`pregnancy_id`) REFERENCES `maternal_pregnancies`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `community_media_target_idx` ON `community_media` (`target_type`,`target_id`,`sort_order`);
--> statement-breakpoint
CREATE INDEX `community_emoji_reactions_target_idx` ON `community_emoji_reactions` (`target_type`,`target_id`);
--> statement-breakpoint
CREATE INDEX `maternal_memories_user_idx` ON `maternal_memories` (`user_id`,`happened_on`);
