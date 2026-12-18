-- The in-app assistant: each person's time zone, so quiet hours follow their own clock
-- (owner review pending). ADDITIVE ONLY: one nullable column on assistant_conversations,
-- a table added by 0044. No existing table outside the assistant is touched.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
ALTER TABLE `assistant_conversations` ADD `time_zone` varchar(64);
