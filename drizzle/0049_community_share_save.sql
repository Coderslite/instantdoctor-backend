-- Mama Cares community: saved posts and reshares (owner review pending).
-- ADDITIVE ONLY: 1 new table and 1 new NULLABLE column on community_posts, with an index.
-- Existing rows get NULL in the new column, so nothing they return changes.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
ALTER TABLE `community_posts` ADD `shared_post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin;
--> statement-breakpoint
CREATE INDEX `community_posts_shared_idx` ON `community_posts` (`shared_post_id`);
--> statement-breakpoint
CREATE TABLE `community_saved_posts` (
	`user_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`post_id` varchar(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `community_saved_posts_pk` PRIMARY KEY(`user_id`,`post_id`)
);
--> statement-breakpoint
ALTER TABLE `community_saved_posts` ADD CONSTRAINT `community_saved_posts_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `community_saved_posts` ADD CONSTRAINT `community_saved_posts_post_id_community_posts_id_fk` FOREIGN KEY (`post_id`) REFERENCES `community_posts`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `community_saved_posts_user_idx` ON `community_saved_posts` (`user_id`,`created_at`);
