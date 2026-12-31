-- Mama Cares community: a picture for each group (owner review pending).
-- ADDITIVE ONLY: 1 new NULLABLE column on community_groups. Existing groups get
-- NULL and keep showing their icon, so nothing they return changes.
-- PENDING OWNER REVIEW before it is applied to any database other than local MAMP.
ALTER TABLE `community_groups` ADD `image_url` varchar(512);
