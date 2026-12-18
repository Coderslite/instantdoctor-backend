import { boolean, decimal, foreignKey, index, int, json, mysqlEnum, mysqlTable, text, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';
import { createdAt, id, money, timestamp, updatedAt } from '../columns.js';
import { admins, users } from './users.js';

/**
 * The in-app assistant (support, onboarding guide, feedback, outreach and
 * sales within strict limits). Every table is new and owned by
 * src/modules/assistant; no existing table or column is changed.
 */

/** Which app a row belongs to. `web` is the landing-site help widget. */
export const ASSISTANT_APPS = ['instant_doctor', 'mama_cares', 'web'] as const;
export type AssistantApp = (typeof ASSISTANT_APPS)[number];

export const ASSISTANT_CONVERSATION_STATUSES = ['open', 'handoff', 'closed'] as const;
/** `ai`: the assistant answers. `staff`: an admin took over; the AI stays quiet. */
export const ASSISTANT_CONVERSATION_MODES = ['ai', 'staff'] as const;

export const assistantConversations = mysqlTable(
  'assistant_conversations',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    app: mysqlEnum('app', ASSISTANT_APPS).notNull(),
    status: mysqlEnum('status', ASSISTANT_CONVERSATION_STATUSES).notNull().default('open'),
    mode: mysqlEnum('mode', ASSISTANT_CONVERSATION_MODES).notNull().default('ai'),
    /** Who spoke first: the user, or the assistant (an outreach greeting). */
    startedBy: mysqlEnum('started_by', ['user', 'assistant']).notNull().default('user'),
    assignedAdminId: id('assigned_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    /** Model tokens spent in this conversation (input + output), for the per-conversation cap. */
    tokensUsed: int('tokens_used').notNull().default(0),
    /** The person's IANA time zone (from the app's X-Timezone header), for quiet hours. */
    timeZone: varchar('time_zone', { length: 64 }),
    lastMessageAt: timestamp('last_message_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('assistant_conversations_user_idx').on(t.userId, t.app, t.createdAt),
    index('assistant_conversations_status_idx').on(t.status, t.lastMessageAt),
  ],
);

export const ASSISTANT_MESSAGE_ROLES = ['user', 'assistant', 'staff'] as const;
export type AssistantMessageRole = (typeof ASSISTANT_MESSAGE_ROLES)[number];

/**
 * What produced an assistant message. `answer` came from the knowledge base or
 * the model; the rest are fixed texts from rules (no model call).
 */
export const ASSISTANT_MESSAGE_KINDS = [
  'text',
  'answer',
  'emergency',
  'health_refusal',
  'handoff',
  'fallback',
  'limit',
  'greeting',
  'offer',
  'opt_out',
] as const;
export type AssistantMessageKind = (typeof ASSISTANT_MESSAGE_KINDS)[number];

export interface AssistantCitation {
  articleId: string;
  slug: string;
  title: string;
  version: number;
}

/** A button under a message. The app maps each type to a screen or call. */
export interface AssistantAction {
  type: 'handoff' | 'book' | 'call_emergency' | 'feedback' | 'navigate' | 'offer' | 'faq';
  label: string;
  /** navigate: the app route; call_emergency: the number; offer: the offer key; faq: the article slug. */
  value?: string;
}

export const assistantMessages = mysqlTable(
  'assistant_messages',
  {
    id: id('id').primaryKey(),
    conversationId: id('conversation_id')
      .notNull()
      .references(() => assistantConversations.id, { onDelete: 'cascade' }),
    role: mysqlEnum('role', ASSISTANT_MESSAGE_ROLES).notNull(),
    /** True only when a language model wrote the text. */
    aiGenerated: boolean('ai_generated').notNull().default(false),
    kind: mysqlEnum('kind', ASSISTANT_MESSAGE_KINDS).notNull().default('text'),
    body: text('body').notNull(),
    citations: json('citations').$type<AssistantCitation[]>(),
    actions: json('actions').$type<AssistantAction[]>(),
    /** The admin who wrote it, for role = staff. */
    staffAdminId: id('staff_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    /** When the user saw a staff or assistant message. */
    readAt: timestamp('read_at'),
    createdAt: createdAt(),
  },
  (t) => [index('assistant_messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

export const ASSISTANT_HANDOFF_REASONS = ['user_request', 'unresolved', 'distress', 'emergency', 'complaint'] as const;
export type AssistantHandoffReason = (typeof ASSISTANT_HANDOFF_REASONS)[number];
export const ASSISTANT_HANDOFF_STATUSES = ['open', 'assigned', 'resolved'] as const;

export const assistantHandoffs = mysqlTable(
  'assistant_handoffs',
  {
    id: id('id').primaryKey(),
    conversationId: id('conversation_id')
      .notNull()
      .references(() => assistantConversations.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: mysqlEnum('reason', ASSISTANT_HANDOFF_REASONS).notNull(),
    note: varchar('note', { length: 500 }),
    status: mysqlEnum('status', ASSISTANT_HANDOFF_STATUSES).notNull().default('open'),
    assignedAdminId: id('assigned_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    assignedAt: timestamp('assigned_at'),
    /** First staff reply: the response timer stops here. */
    firstResponseAt: timestamp('first_response_at'),
    resolvedAt: timestamp('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_handoffs_status_idx').on(t.status, t.createdAt),
    index('assistant_handoffs_conversation_idx').on(t.conversationId),
  ],
);

/** Why someone did not use the app (the survey) or what was hard (onboarding). */
export const FEEDBACK_REASONS = [
  'did_not_understand',
  'price',
  'no_doctor_available',
  'for_someone_else',
  'just_exploring',
  'technical_problem',
  'hard_to_use',
  'other',
] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
/** `survey`: why didn't you use the app. `onboarding`: is anything hard to use. `assistant`: sent from the chat. */
export const FEEDBACK_SOURCES = ['survey', 'onboarding', 'assistant'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

export const assistantFeedbackReports = mysqlTable(
  'assistant_feedback_reports',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').references(() => users.id, { onDelete: 'cascade' }),
    app: mysqlEnum('app', ASSISTANT_APPS).notNull(),
    source: mysqlEnum('source', FEEDBACK_SOURCES).notNull(),
    /** `dismissed`: the user closed the prompt; recorded so it is never offered again. */
    status: mysqlEnum('status', ['submitted', 'dismissed']).notNull(),
    reasons: json('reasons').$type<FeedbackReason[]>(),
    comment: varchar('comment', { length: 2000 }),
    /** Unchecked by default; may we contact them about this answer. */
    contactConsent: boolean('contact_consent').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_feedback_user_idx').on(t.userId, t.app, t.source),
    index('assistant_feedback_created_idx').on(t.createdAt),
  ],
);

/**
 * Consent, one row per change (an append-only history); the latest row of a
 * kind is the current answer. `marketing` and `survey_contact` are opt-ins
 * (absent = no). `outreach` is an opt-out (absent = allowed; granted=false
 * stops proactive messages, also set for distress and complaints).
 */
export const CONSENT_KINDS = ['marketing', 'survey_contact', 'outreach'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export const CONSENT_SOURCES = ['signup', 'settings', 'assistant', 'survey', 'distress', 'complaint', 'admin'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export const assistantConsentFlags = mysqlTable(
  'assistant_consent_flags',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: mysqlEnum('kind', CONSENT_KINDS).notNull(),
    granted: boolean('granted').notNull(),
    source: mysqlEnum('source', CONSENT_SOURCES).notNull(),
    app: mysqlEnum('app', ASSISTANT_APPS),
    createdAt: createdAt(),
  },
  (t) => [index('assistant_consent_user_idx').on(t.userId, t.kind, t.createdAt)],
);

export const OUTREACH_CHANNELS = ['in_app', 'push'] as const;
export const OUTREACH_STATUSES = ['sent', 'replied', 'opted_out', 'complained'] as const;

export const assistantOutreachEvents = mysqlTable(
  'assistant_outreach_events',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    app: mysqlEnum('app', ASSISTANT_APPS).notNull(),
    channel: mysqlEnum('channel', OUTREACH_CHANNELS).notNull(),
    status: mysqlEnum('status', OUTREACH_STATUSES).notNull().default('sent'),
    conversationId: id('conversation_id'),
    repliedAt: timestamp('replied_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_outreach_user_idx').on(t.userId, t.createdAt),
    index('assistant_outreach_created_idx').on(t.createdAt),
    // Named by hand: the generated name is longer than MySQL's 64 characters.
    foreignKey({ name: 'assistant_outreach_conversation_fk', columns: [t.conversationId], foreignColumns: [assistantConversations.id] }).onDelete(
      'set null',
    ),
  ],
);

export const SALES_EVENTS = ['shown', 'accepted', 'declined', 'purchased'] as const;
export type SalesEvent = (typeof SALES_EVENTS)[number];

export const assistantSalesEvents = mysqlTable(
  'assistant_sales_events',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').references(() => users.id, { onDelete: 'set null' }),
    app: mysqlEnum('app', ASSISTANT_APPS).notNull(),
    /** Which offer (see assistant.sales.ts), e.g. family_care. */
    offerKey: varchar('offer_key', { length: 64 }).notNull(),
    event: mysqlEnum('event', SALES_EVENTS).notNull(),
    /** The price shown, read from the backend's plans at the time. */
    amount: money('amount'),
    currency: varchar('currency', { length: 3 }),
    /** purchased: the payment the backend verified (payments.reference). */
    paymentReference: varchar('payment_reference', { length: 64 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_sales_user_idx').on(t.userId, t.createdAt),
    index('assistant_sales_offer_idx').on(t.offerKey, t.event, t.createdAt),
    uniqueIndex('assistant_sales_payment_uq').on(t.paymentReference),
  ],
);

/** Which app's help an article belongs to; `all` shows in every app. */
export const KNOWLEDGE_SCOPES = ['instant_doctor', 'mama_cares', 'all'] as const;
export type KnowledgeScope = (typeof KNOWLEDGE_SCOPES)[number];
export const KNOWLEDGE_STATUSES = ['draft', 'published', 'unpublished'] as const;

/**
 * App help articles only, never clinical content. Every edit makes a new
 * version that goes back to draft; publishing needs a named product reviewer.
 */
export const assistantKnowledgeArticles = mysqlTable(
  'assistant_knowledge_articles',
  {
    id: id('id').primaryKey(),
    slug: varchar('slug', { length: 120 }).notNull(),
    scope: mysqlEnum('scope', KNOWLEDGE_SCOPES).notNull().default('all'),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    /** Extra words people use for this topic, to help matching. */
    keywords: json('keywords').$type<string[]>(),
    version: int('version').notNull().default(1),
    status: mysqlEnum('status', KNOWLEDGE_STATUSES).notNull().default('draft'),
    reviewerName: varchar('reviewer_name', { length: 120 }),
    reviewedAt: timestamp('reviewed_at'),
    publishedAt: timestamp('published_at'),
    updatedByAdminId: id('updated_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('assistant_kb_slug_uq').on(t.slug), index('assistant_kb_status_idx').on(t.status, t.scope)],
);

export const ASSISTANT_FEATURES = ['support', 'onboarding', 'sales', 'outreach', 'feedback'] as const;
export type AssistantFeature = (typeof ASSISTANT_FEATURES)[number];

/** One row per model call, so the cost of each flow can be seen. */
export const assistantTokenUsage = mysqlTable(
  'assistant_token_usage',
  {
    id: id('id').primaryKey(),
    conversationId: id('conversation_id'),
    userId: id('user_id').references(() => users.id, { onDelete: 'set null' }),
    app: mysqlEnum('app', ASSISTANT_APPS).notNull(),
    feature: mysqlEnum('feature', ASSISTANT_FEATURES).notNull(),
    provider: varchar('provider', { length: 32 }).notNull(),
    model: varchar('model', { length: 64 }).notNull(),
    inputTokens: int('input_tokens').notNull().default(0),
    outputTokens: int('output_tokens').notNull().default(0),
    cacheReadTokens: int('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: int('cache_write_tokens').notNull().default(0),
    costUsd: decimal('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('assistant_usage_created_idx').on(t.createdAt),
    index('assistant_usage_feature_idx').on(t.feature, t.createdAt),
    // Named by hand: the generated name is longer than MySQL's 64 characters.
    foreignKey({ name: 'assistant_usage_conversation_fk', columns: [t.conversationId], foreignColumns: [assistantConversations.id] }).onDelete('set null'),
  ],
);

export const PUSH_TOKEN_APPS = ['instant_doctor', 'mama_cares'] as const;
export const PUSH_PLATFORMS = ['android', 'ios', 'web'] as const;

/**
 * Push tokens for apps that must not share `users.fcm_token`, which stays the
 * Instant Doctor app's token. Mama Cares registers here, so its token never
 * takes over the live app's appointment, order and payment pushes. One row
 * per device token; a token moves to whoever signs in on that device.
 */
export const appPushTokens = mysqlTable(
  'app_push_tokens',
  {
    id: id('id').primaryKey(),
    userId: id('user_id').notNull(),
    app: mysqlEnum('app', PUSH_TOKEN_APPS).notNull(),
    token: varchar('token', { length: 512 }).notNull(),
    platform: mysqlEnum('platform', PUSH_PLATFORMS).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('app_push_tokens_token_uq').on(t.token),
    index('app_push_tokens_user_idx').on(t.userId, t.app),
    foreignKey({ name: 'app_push_tokens_user_fk', columns: [t.userId], foreignColumns: [users.id] }).onDelete('cascade'),
  ],
);
