import { boolean, index, int, json, mysqlEnum, mysqlTable, primaryKey, text, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';
import { createdAt, id, timestamp, updatedAt } from '../columns.js';
import { admins, users } from './users.js';

/**
 * Mama Cares community. Every table is new, prefixed `community_` (a `reports`
 * table already exists) and owned by src/modules/community. No existing table
 * or column is changed.
 */

export const COMMUNITY_GROUP_KINDS = ['general', 'due_month', 'city', 'first_time', 'twins', 'postpartum', 'topic'] as const;
/** `public`: any signed-in user can read it. `invite_only`: members only; joining needs an invite or approval. */
export const COMMUNITY_VISIBILITIES = ['public', 'invite_only'] as const;

/** How a person appears in the community: a display name and an id that is not their account id. */
export const communityProfiles = mysqlTable(
  'community_profiles',
  {
    userId: id('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
    /** Shown to other members and used to block or report; never the account id. */
    memberId: id('member_id').notNull(),
    displayName: varchar('display_name', { length: 40 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('community_profiles_member_uq').on(t.memberId)],
);

/** Phone check for posting. Separate from users.phone_number, which is never written from here. */
export const communityPhoneVerifications = mysqlTable(
  'community_phone_verifications',
  {
    userId: id('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
    /** E.164. Set once the code is confirmed; one account per number. */
    verifiedPhone: varchar('verified_phone', { length: 20 }),
    verifiedAt: timestamp('verified_at'),
    pendingPhone: varchar('pending_phone', { length: 20 }),
    codeHash: varchar('code_hash', { length: 64 }),
    codeExpiresAt: timestamp('code_expires_at'),
    attempts: int('attempts').notNull().default(0),
    lastSentAt: timestamp('last_sent_at'),
    sentToday: int('sent_today').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('community_phone_verified_uq').on(t.verifiedPhone)],
);

export const communityAcceptedRules = mysqlTable(
  'community_accepted_rules',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    version: varchar('version', { length: 20 }).notNull(),
    acceptedAt: timestamp('accepted_at').notNull(),
  },
  (t) => [uniqueIndex('community_accepted_rules_uq').on(t.userId, t.version)],
);

export const communityGroups = mysqlTable(
  'community_groups',
  {
    id: id('id').primaryKey(),
    slug: varchar('slug', { length: 80 }).notNull(),
    kind: mysqlEnum('kind', COMMUNITY_GROUP_KINDS).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    description: varchar('description', { length: 500 }).notNull().default(''),
    rules: text('rules'),
    visibility: mysqlEnum('visibility', COMMUNITY_VISIBILITIES).notNull().default('public'),
    /** `YYYY-MM`, for due-month groups. */
    dueMonth: varchar('due_month', { length: 7 }),
    city: varchar('city', { length: 80 }),
    /** Null uses the default from the config. */
    sizeLimit: int('size_limit'),
    /** Public link to the group's picture, set in the admin. Null shows the kind's icon. */
    imageUrl: varchar('image_url', { length: 512 }),
    status: mysqlEnum('status', ['active', 'archived']).notNull().default('active'),
    createdByAdminId: id('created_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('community_groups_slug_uq').on(t.slug), index('community_groups_status_idx').on(t.status, t.kind)],
);

export const COMMUNITY_MEMBERSHIP_STATUSES = ['active', 'requested', 'left', 'removed', 'declined'] as const;

export const communityGroupMemberships = mysqlTable(
  'community_group_memberships',
  {
    id: id('id').primaryKey(),
    groupId: id('group_id').notNull().references(() => communityGroups.id, { onDelete: 'cascade' }),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', COMMUNITY_MEMBERSHIP_STATUSES).notNull(),
    /** Muted: still a member, no notifications. */
    mutedAt: timestamp('muted_at'),
    joinedAt: timestamp('joined_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('community_memberships_uq').on(t.groupId, t.userId), index('community_memberships_user_idx').on(t.userId, t.status)],
);

export const communityGroupInvites = mysqlTable(
  'community_group_invites',
  {
    id: id('id').primaryKey(),
    groupId: id('group_id').notNull().references(() => communityGroups.id, { onDelete: 'cascade' }),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', ['pending', 'accepted', 'revoked']).notNull().default('pending'),
    invitedByAdminId: id('invited_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('community_invites_uq').on(t.groupId, t.userId)],
);

/** Staff who may moderate. `lead` also manages groups, roster, staff and switches. Full admins are leads already. */
export const COMMUNITY_STAFF_ROLES = ['moderator', 'lead'] as const;
export const communityStaff = mysqlTable('community_staff', {
  adminId: id('admin_id').primaryKey().references(() => admins.id, { onDelete: 'cascade' }),
  role: mysqlEnum('role', COMMUNITY_STAFF_ROLES).notNull(),
  grantedByAdminId: id('granted_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** The moderators named on a group. */
export const communityGroupModerators = mysqlTable(
  'community_group_moderators',
  {
    id: id('id').primaryKey(),
    groupId: id('group_id').notNull().references(() => communityGroups.id, { onDelete: 'cascade' }),
    adminId: id('admin_id').notNull().references(() => admins.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_group_moderators_uq').on(t.groupId, t.adminId)],
);

export const communityModeratorRoster = mysqlTable(
  'community_moderator_roster',
  {
    id: id('id').primaryKey(),
    adminId: id('admin_id').notNull().references(() => admins.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at').notNull(),
    endsAt: timestamp('ends_at').notNull(),
    createdByAdminId: id('created_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('community_roster_time_idx').on(t.startsAt, t.endsAt)],
);

export const COMMUNITY_SESSION_STATUSES = ['scheduled', 'cancelled', 'ended'] as const;
export const communityDoctorSessions = mysqlTable(
  'community_doctor_sessions',
  {
    id: id('id').primaryKey(),
    groupId: id('group_id').notNull().references(() => communityGroups.id, { onDelete: 'cascade' }),
    doctorId: id('doctor_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 150 }).notNull(),
    description: varchar('description', { length: 1000 }).notNull().default(''),
    startsAt: timestamp('starts_at').notNull(),
    endsAt: timestamp('ends_at').notNull(),
    status: mysqlEnum('status', COMMUNITY_SESSION_STATUSES).notNull().default('scheduled'),
    reminderSentAt: timestamp('reminder_sent_at'),
    createdByAdminId: id('created_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('community_sessions_group_idx').on(t.groupId, t.startsAt), index('community_sessions_status_idx').on(t.status, t.startsAt)],
);

export const COMMUNITY_POST_KINDS = ['member', 'poll', 'milestone', 'staff_thread', 'session'] as const;
export type CommunityPostKind = (typeof COMMUNITY_POST_KINDS)[number];
/** `held`: waiting for a moderator. `hidden`: hidden by a moderator. `deleted`: by the author. */
export const COMMUNITY_CONTENT_STATUSES = ['visible', 'held', 'hidden', 'deleted'] as const;
export type CommunityContentStatus = (typeof COMMUNITY_CONTENT_STATUSES)[number];

export const communityPosts = mysqlTable(
  'community_posts',
  {
    id: id('id').primaryKey(),
    groupId: id('group_id').notNull().references(() => communityGroups.id, { onDelete: 'cascade' }),
    authorUserId: id('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorAdminId: id('author_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    kind: mysqlEnum('kind', COMMUNITY_POST_KINDS).notNull().default('member'),
    title: varchar('title', { length: 150 }).notNull(),
    body: text('body').notNull(),
    status: mysqlEnum('status', COMMUNITY_CONTENT_STATUSES).notNull(),
    /** Rule codes that matched when it was posted, e.g. ["medication"]. */
    flags: json('flags').$type<string[]>().notNull(),
    isEmergency: boolean('is_emergency').notNull().default(false),
    /** Weekly staff thread: posting a new one unpins the last. */
    isWeekly: boolean('is_weekly').notNull().default(false),
    milestoneWeek: int('milestone_week'),
    /**
     * A reshare: the post it shares. Always an original, never another
     * reshare. No foreign key, so a removed original still reads as
     * "no longer available" rather than vanishing.
     */
    sharedPostId: id('shared_post_id'),
    sessionId: id('session_id').references(() => communityDoctorSessions.id, { onDelete: 'cascade' }),
    pinnedAt: timestamp('pinned_at'),
    score: int('score').notNull().default(0),
    meTooCount: int('me_too_count').notNull().default(0),
    replyCount: int('reply_count').notNull().default(0),
    lastActivityAt: timestamp('last_activity_at').notNull(),
    editedAt: timestamp('edited_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('community_posts_active_idx').on(t.groupId, t.status, t.lastActivityAt),
    index('community_posts_new_idx').on(t.groupId, t.status, t.createdAt),
    index('community_posts_top_idx').on(t.groupId, t.status, t.score),
    index('community_posts_author_idx').on(t.authorUserId, t.createdAt),
    index('community_posts_shared_idx').on(t.sharedPostId),
  ],
);

export const communityReplies = mysqlTable(
  'community_replies',
  {
    id: id('id').primaryKey(),
    postId: id('post_id').notNull().references(() => communityPosts.id, { onDelete: 'cascade' }),
    parentId: id('parent_id'),
    /** 1 for a reply to the post. */
    depth: int('depth').notNull().default(1),
    /** `doctor`: written by the session's doctor. `staff`: a moderator. */
    authorKind: mysqlEnum('author_kind', ['member', 'doctor', 'staff']).notNull().default('member'),
    authorUserId: id('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorAdminId: id('author_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    /** A moderator typed the doctor's answer for them; shown as such. */
    onBehalfOfDoctorId: id('on_behalf_of_doctor_id').references(() => users.id, { onDelete: 'set null' }),
    /** The approved session question this answers. */
    questionId: id('question_id'),
    body: text('body').notNull(),
    status: mysqlEnum('status', COMMUNITY_CONTENT_STATUSES).notNull(),
    flags: json('flags').$type<string[]>().notNull(),
    isEmergency: boolean('is_emergency').notNull().default(false),
    score: int('score').notNull().default(0),
    pinnedAt: timestamp('pinned_at'),
    editedAt: timestamp('edited_at'),
    deletedAt: timestamp('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('community_replies_post_idx').on(t.postId, t.createdAt),
    index('community_replies_author_idx').on(t.authorUserId, t.createdAt),
  ],
);

export const COMMUNITY_VOTE_TARGETS = ['post', 'reply'] as const;
export const communityVotes = mysqlTable(
  'community_votes',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    targetType: mysqlEnum('target_type', COMMUNITY_VOTE_TARGETS).notNull(),
    targetId: id('target_id').notNull(),
    /** 1 up, -1 down, 0 withdrawn (kept, so taking votes back still counts towards the daily limit). */
    value: int('value').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('community_votes_uq').on(t.userId, t.targetType, t.targetId),
    index('community_votes_target_idx').on(t.targetType, t.targetId),
  ],
);

export const communityReactions = mysqlTable(
  'community_reactions',
  {
    id: id('id').primaryKey(),
    postId: id('post_id').notNull().references(() => communityPosts.id, { onDelete: 'cascade' }),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', ['me_too']).notNull().default('me_too'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_reactions_uq').on(t.postId, t.userId, t.kind)],
);

export const communityPolls = mysqlTable(
  'community_polls',
  {
    id: id('id').primaryKey(),
    postId: id('post_id').notNull().references(() => communityPosts.id, { onDelete: 'cascade' }),
    /** One of the allowed topics in the config. */
    topic: varchar('topic', { length: 40 }).notNull(),
    closesAt: timestamp('closes_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_polls_post_uq').on(t.postId)],
);

export const communityPollOptions = mysqlTable(
  'community_poll_options',
  {
    id: id('id').primaryKey(),
    pollId: id('poll_id').notNull().references(() => communityPolls.id, { onDelete: 'cascade' }),
    label: varchar('label', { length: 80 }).notNull(),
    sortOrder: int('sort_order').notNull(),
  },
  (t) => [index('community_poll_options_idx').on(t.pollId, t.sortOrder)],
);

export const communityPollVotes = mysqlTable(
  'community_poll_votes',
  {
    id: id('id').primaryKey(),
    pollId: id('poll_id').notNull().references(() => communityPolls.id, { onDelete: 'cascade' }),
    optionId: id('option_id').notNull().references(() => communityPollOptions.id, { onDelete: 'cascade' }),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_poll_votes_uq').on(t.pollId, t.userId)],
);

export const COMMUNITY_QUESTION_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const communitySessionQuestions = mysqlTable(
  'community_session_questions',
  {
    id: id('id').primaryKey(),
    sessionId: id('session_id').notNull().references(() => communityDoctorSessions.id, { onDelete: 'cascade' }),
    userId: id('user_id').references(() => users.id, { onDelete: 'set null' }),
    body: varchar('body', { length: 1000 }).notNull(),
    status: mysqlEnum('status', COMMUNITY_QUESTION_STATUSES).notNull().default('pending'),
    flags: json('flags').$type<string[]>().notNull(),
    isEmergency: boolean('is_emergency').notNull().default(false),
    reviewedByAdminId: id('reviewed_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    reviewReason: varchar('review_reason', { length: 500 }),
    reviewedAt: timestamp('reviewed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('community_questions_session_idx').on(t.sessionId, t.status, t.createdAt),
    index('community_questions_user_idx').on(t.userId, t.createdAt),
  ],
);

export const communityBlocks = mysqlTable(
  'community_blocks',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    blockedUserId: id('blocked_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_blocks_uq').on(t.userId, t.blockedUserId), index('community_blocks_blocked_idx').on(t.blockedUserId)],
);

export const COMMUNITY_TARGET_TYPES = ['post', 'reply', 'question', 'user'] as const;
export type CommunityTargetType = (typeof COMMUNITY_TARGET_TYPES)[number];

/** What a person can choose when reporting. */
export const COMMUNITY_REPORT_REASONS = [
  'threat',
  'emergency',
  'minor',
  'self_harm',
  'dangerous_advice',
  'harassment',
  'selling',
  'spam',
  'privacy',
  'other',
] as const;
export type CommunityReportReason = (typeof COMMUNITY_REPORT_REASONS)[number];

/**
 * Anything a moderator must look at: reports from people, and the automatic
 * screening (`source = system`). The queue groups open rows by item.
 */
export const communityReports = mysqlTable(
  'community_reports',
  {
    id: id('id').primaryKey(),
    source: mysqlEnum('source', ['member', 'system']).notNull(),
    reporterUserId: id('reporter_user_id').references(() => users.id, { onDelete: 'set null' }),
    targetType: mysqlEnum('target_type', COMMUNITY_TARGET_TYPES).notNull(),
    targetId: id('target_id').notNull(),
    targetUserId: id('target_user_id').references(() => users.id, { onDelete: 'set null' }),
    groupId: id('group_id').references(() => communityGroups.id, { onDelete: 'set null' }),
    /** A report reason, or a screening rule code for system reports. */
    reason: varchar('reason', { length: 40 }).notNull(),
    note: varchar('note', { length: 1000 }),
    isUrgent: boolean('is_urgent').notNull().default(false),
    /** When a moderator must have looked at it, from the response times in the config. */
    dueAt: timestamp('due_at').notNull(),
    status: mysqlEnum('status', ['open', 'resolved']).notNull().default('open'),
    resolvedByActionId: id('resolved_by_action_id'),
    resolvedAt: timestamp('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('community_reports_queue_idx').on(t.status, t.isUrgent, t.dueAt),
    index('community_reports_target_idx').on(t.targetType, t.targetId, t.status),
    index('community_reports_reporter_idx').on(t.reporterUserId, t.createdAt),
  ],
);

export const COMMUNITY_MODERATION_ACTIONS = [
  'hide',
  'restore',
  'dismiss',
  'warn',
  'remove_from_group',
  'suspend',
  'lift_suspension',
  'escalate_clinical',
  'escalate_legal',
] as const;
export type CommunityModerationAction = (typeof COMMUNITY_MODERATION_ACTIONS)[number];

export const communityModerationActions = mysqlTable(
  'community_moderation_actions',
  {
    id: id('id').primaryKey(),
    adminId: id('admin_id').references(() => admins.id, { onDelete: 'set null' }),
    action: mysqlEnum('action', COMMUNITY_MODERATION_ACTIONS).notNull(),
    targetType: mysqlEnum('target_type', COMMUNITY_TARGET_TYPES).notNull(),
    targetId: id('target_id').notNull(),
    targetUserId: id('target_user_id').references(() => users.id, { onDelete: 'set null' }),
    groupId: id('group_id').references(() => communityGroups.id, { onDelete: 'set null' }),
    reason: varchar('reason', { length: 1000 }).notNull(),
    details: json('details').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('community_actions_target_idx').on(t.targetType, t.targetId, t.createdAt),
    index('community_actions_user_idx').on(t.targetUserId, t.createdAt),
  ],
);

/** Community access only: the person's Instant Doctor and Mama Cares accounts keep working. */
export const communitySuspensions = mysqlTable(
  'community_suspensions',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    adminId: id('admin_id').references(() => admins.id, { onDelete: 'set null' }),
    reason: varchar('reason', { length: 1000 }).notNull(),
    /** Null: until lifted. */
    endsAt: timestamp('ends_at'),
    liftedAt: timestamp('lifted_at'),
    createdAt: createdAt(),
  },
  (t) => [index('community_suspensions_user_idx').on(t.userId, t.liftedAt, t.endsAt)],
);

export const communityAppeals = mysqlTable(
  'community_appeals',
  {
    id: id('id').primaryKey(),
    suspensionId: id('suspension_id').notNull().references(() => communitySuspensions.id, { onDelete: 'cascade' }),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    body: varchar('body', { length: 2000 }).notNull(),
    status: mysqlEnum('status', ['open', 'upheld', 'overturned']).notNull().default('open'),
    reviewerAdminId: id('reviewer_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    reviewReason: varchar('review_reason', { length: 1000 }),
    decidedAt: timestamp('decided_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('community_appeals_suspension_uq').on(t.suspensionId), index('community_appeals_status_idx').on(t.status, t.createdAt)],
);

/** Clinical risk goes to a doctor; criminal matters to a named staff member. */
export const communityEscalations = mysqlTable(
  'community_escalations',
  {
    id: id('id').primaryKey(),
    kind: mysqlEnum('kind', ['clinical', 'legal']).notNull(),
    targetType: mysqlEnum('target_type', COMMUNITY_TARGET_TYPES).notNull(),
    targetId: id('target_id').notNull(),
    doctorId: id('doctor_id').references(() => users.id, { onDelete: 'set null' }),
    /** The legal contact's name at the time, from the config. */
    contactName: varchar('contact_name', { length: 150 }),
    note: varchar('note', { length: 1000 }).notNull(),
    status: mysqlEnum('status', ['open', 'closed']).notNull().default('open'),
    outcome: varchar('outcome', { length: 1000 }),
    createdByAdminId: id('created_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    closedAt: timestamp('closed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('community_escalations_status_idx').on(t.status, t.createdAt), index('community_escalations_doctor_idx').on(t.doctorId, t.status)],
);

/** What the member is told: replies, moderator decisions, session reminders. Kept apart from `notifications`, which Instant Doctor shows. */
export const COMMUNITY_NOTICE_KINDS = ['reply', 'moderation', 'appeal', 'session', 'membership'] as const;
export const communityNotices = mysqlTable(
  'community_notices',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', COMMUNITY_NOTICE_KINDS).notNull(),
    title: varchar('title', { length: 150 }).notNull(),
    body: varchar('body', { length: 1200 }).notNull(),
    postId: id('post_id'),
    sessionId: id('session_id'),
    readAt: timestamp('read_at'),
    createdAt: createdAt(),
  },
  (t) => [index('community_notices_user_idx').on(t.userId, t.createdAt)],
);

/** Append-only: every moderation decision, role change, roster change and switch. */
export const communityAuditLog = mysqlTable(
  'community_audit_log',
  {
    id: id('id').primaryKey(),
    adminId: id('admin_id').references(() => admins.id, { onDelete: 'set null' }),
    /** The admin's name at the time, so the log still reads after an account is removed. */
    adminName: varchar('admin_name', { length: 128 }).notNull(),
    action: varchar('action', { length: 60 }).notNull(),
    targetType: varchar('target_type', { length: 30 }),
    targetId: varchar('target_id', { length: 64 }),
    reason: varchar('reason', { length: 1000 }),
    details: json('details').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('community_audit_time_idx').on(t.createdAt), index('community_audit_admin_idx').on(t.adminId, t.createdAt), index('community_audit_action_idx').on(t.action, t.createdAt)],
);

// ─── Photos and emoji reactions (added later; new tables only) ─────────────

export const COMMUNITY_MEDIA_TARGETS = ['post', 'reply'] as const;
export type CommunityMediaTarget = (typeof COMMUNITY_MEDIA_TARGETS)[number];

/**
 * Photos on a post or reply. The picture itself is a private `files` row
 * (purpose `community_image`) uploaded by the author; each file is used once.
 */
export const communityMedia = mysqlTable(
  'community_media',
  {
    id: id('id').primaryKey(),
    targetType: mysqlEnum('target_type', COMMUNITY_MEDIA_TARGETS).notNull(),
    targetId: id('target_id').notNull(),
    fileId: id('file_id').notNull(),
    uploaderUserId: id('uploader_user_id').references(() => users.id, { onDelete: 'set null' }),
    sortOrder: int('sort_order').notNull().default(0),
    /** As the app measured it, so the feed can keep the space before it loads. */
    width: int('width'),
    height: int('height'),
    createdAt: createdAt(),
  },
  (t) => [index('community_media_target_idx').on(t.targetType, t.targetId, t.sortOrder), uniqueIndex('community_media_file_uq').on(t.fileId)],
);

/** Keys, not emoji characters, so the database never has to store them. The app draws them. */
export const COMMUNITY_EMOJIS = ['heart', 'laugh', 'hug', 'pray', 'celebrate', 'wow'] as const;
export type CommunityEmoji = (typeof COMMUNITY_EMOJIS)[number];

/** One emoji per person per post or reply; choosing another replaces it. */
export const communityEmojiReactions = mysqlTable(
  'community_emoji_reactions',
  {
    id: id('id').primaryKey(),
    targetType: mysqlEnum('target_type', COMMUNITY_MEDIA_TARGETS).notNull(),
    targetId: id('target_id').notNull(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emoji: mysqlEnum('emoji', COMMUNITY_EMOJIS).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('community_emoji_reactions_uq').on(t.userId, t.targetType, t.targetId),
    index('community_emoji_reactions_target_idx').on(t.targetType, t.targetId),
  ],
);

/** Posts she bookmarked. Only she sees them, and nobody is told. */
export const communitySavedPosts = mysqlTable(
  'community_saved_posts',
  {
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    postId: id('post_id')
      .notNull()
      .references(() => communityPosts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.postId], name: 'community_saved_posts_pk' }), index('community_saved_posts_user_idx').on(t.userId, t.createdAt)],
);
