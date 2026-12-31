import { z } from 'zod';
import {
  COMMUNITY_EMOJIS,
  COMMUNITY_GROUP_KINDS,
  COMMUNITY_MODERATION_ACTIONS,
  COMMUNITY_REPORT_REASONS,
  COMMUNITY_STAFF_ROLES,
  COMMUNITY_TARGET_TYPES,
  COMMUNITY_VISIBILITIES,
} from '../../db/schema/index.js';
import { paginationQuery } from '../../lib/pagination.js';
import { isoDateTime } from '../../lib/validation.js';
import { COMMUNITY_CONFIG } from './community.config.js';

/** Request shapes, shared by the routes and the API docs. */

const L = COMMUNITY_CONFIG.limits;
const id = z.string().min(1).max(36);
const title = z.string().trim().min(3).max(L.title);
const body = z.string().trim().min(1).max(L.body);
const replyBody = z.string().trim().min(1).max(L.reply);
const reason = z.string().trim().min(3).max(1000);
/** Query strings carry text: "false" must not count as true. */
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const displayName = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[\p{L}\p{M}\p{N} .'’-]+$/u, 'Use letters and numbers only');

export const displayNameSchema = z.object({ displayName }).strict();
export const acceptRulesSchema = z.object({ version: z.string().min(1).max(20), displayName: displayName.optional() }).strict();
export const phoneStartSchema = z.object({ phone: z.string().trim().min(5).max(25) }).strict();
export const phoneConfirmSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
export const checkSchema = z.object({ text: z.string().max(L.title + L.body + 10) }).strict();

/**
 * `from` and `after` keep her place in the newest posts: `from` is that post and older ones, newest first;
 * `after` is the posts newer than it, oldest first. Both ignore `sort`.
 */
export const feedQuery = paginationQuery.extend({
  sort: z.enum(['top', 'newest', 'active']).default('active'),
  from: z.string().trim().min(1).max(36).optional(),
  after: z.string().trim().min(1).max(36).optional(),
});
export const groupFeedQuery = feedQuery.extend({ q: z.string().trim().min(2).max(80).optional() });
export const repliesQuery = paginationQuery.extend({ limit: z.coerce.number().int().min(1).max(100).default(100) });
export const muteSchema = z.object({ muted: z.boolean() }).strict();
/** A photo she uploaded (purpose `community_image`), with its size as the app measured it. */
const image = z
  .object({ fileId: id, width: z.number().int().min(1).max(20000).optional(), height: z.number().int().min(1).max(20000).optional() })
  .strict();
const P = COMMUNITY_CONFIG.photos;
export type ImageInput = z.infer<typeof image>;
/** Text, photos, or both. */
const textOrPhotos = (max: number) => (v: { body: string; images: unknown[] }) => v.body.length > 0 || (v.images.length > 0 && v.images.length <= max);

/** A member's post has no title; polls, team threads and sessions do. */
export const postSchema = z
  .object({ body: z.string().trim().max(L.body).default(''), images: z.array(image).max(P.perPost).default([]) })
  .strict()
  .refine(textOrPhotos(P.perPost), { message: 'Write something or add a photo', path: ['body'] });
export const editPostSchema = z.object({ body }).strict();
export const replySchema = z
  .object({ body: z.string().trim().max(L.reply).default(''), parentId: id.optional(), images: z.array(image).max(P.perReply).default([]) })
  .strict()
  .refine(textOrPhotos(P.perReply), { message: 'Write something or add a photo', path: ['body'] });
/** An emoji key, or null to take hers back. */
export const reactionSchema = z.object({ emoji: z.enum(COMMUNITY_EMOJIS).nullable() }).strict();
/** A reshare: the group to share into, and a few words of her own (optional). */
export const reshareSchema = z.object({ groupId: z.string().min(1).max(36), body: z.string().trim().max(1000).default('') }).strict();
export const saveSchema = z.object({ saved: z.boolean() }).strict();
export const editReplySchema = z.object({ body: replyBody }).strict();
export const pollSchema = z
  .object({
    topic: z.enum(COMMUNITY_CONFIG.pollTopics.map((t) => t.key) as [string, ...string[]]),
    question: title,
    options: z.array(z.string().trim().min(1).max(80)).min(COMMUNITY_CONFIG.poll.minOptions).max(COMMUNITY_CONFIG.poll.maxOptions),
  })
  .strict();
export const pollVoteSchema = z.object({ optionId: id }).strict();
export const milestoneSchema = z
  .object({
    note: z.string().trim().max(500).default(''),
    images: z.array(image).max(P.perPost).default([]),
    /** Absent or 'week': "I reached week X". Otherwise a key from COMMUNITY_CONFIG.milestoneMoments. */
    moment: z.string().trim().min(1).max(40).optional(),
  })
  .strict();
export const voteSchema = z.object({ value: z.union([z.literal(1), z.literal(0), z.literal(-1)]) }).strict();
export const meTooSchema = z.object({ on: z.boolean() }).strict();
export const reportSchema = z
  .object({
    targetType: z.enum(COMMUNITY_TARGET_TYPES),
    /** A post, reply or question id, or a member id for `user`. */
    targetId: id,
    reason: z.enum(COMMUNITY_REPORT_REASONS),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
export const appealSchema = z.object({ body: z.string().trim().min(10).max(2000) }).strict();
export const questionSchema = z.object({ body: z.string().trim().min(5).max(L.question) }).strict();
export const sessionsQuery = z.object({ groupId: id.optional() });
export const answerSchema = z.object({ body, questionId: id.optional() }).strict();
export const outcomeSchema = z.object({ outcome: reason }).strict();

// ─── Admin ───────────────────────────────────────────────────────────────────

const groupFields = {
  kind: z.enum(COMMUNITY_GROUP_KINDS),
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().max(500),
  rules: z.string().trim().max(5000).nullable(),
  visibility: z.enum(COMMUNITY_VISIBILITIES),
  dueMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable(),
  city: z.string().trim().min(2).max(80).nullable(),
  sizeLimit: z.number().int().min(2).max(100_000).nullable(),
};
export const createGroupSchema = z
  .object({
    ...groupFields,
    description: groupFields.description.default(''),
    rules: groupFields.rules.default(null),
    visibility: groupFields.visibility.default('public'),
    dueMonth: groupFields.dueMonth.default(null),
    city: groupFields.city.default(null),
    sizeLimit: groupFields.sizeLimit.default(null),
  })
  .strict();
export const updateGroupSchema = z
  .object({ ...groupFields, status: z.enum(['active', 'archived']) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const groupImageSchema = z.object({ fileId: id }).strict();
export const groupModeratorsSchema = z.object({ adminIds: z.array(id).max(50) }).strict();
export const membersQuery = paginationQuery.extend({ status: z.enum(['active', 'requested', 'removed']).default('active') });
export const joinDecisionSchema = z.object({ approve: z.boolean(), reason: reason.optional() }).strict();
export const inviteSchema = z.object({ email: z.email().max(255) }).strict();
export const staffThreadSchema = z.object({ title, body, isWeekly: z.boolean().default(false) }).strict();
export const pinSchema = z.object({ pinned: z.boolean() }).strict();

export const queueQuery = paginationQuery.extend({ groupId: id.optional(), source: z.enum(['member', 'system']).optional(), urgent: flag.optional() });
export const actionSchema = z
  .object({
    targetType: z.enum(COMMUNITY_TARGET_TYPES),
    targetId: id,
    action: z.enum(COMMUNITY_MODERATION_ACTIONS),
    reason,
    durationDays: z.number().int().min(1).max(COMMUNITY_CONFIG.maxSuspensionDays).optional(),
    doctorId: id.optional(),
    groupId: id.optional(),
    alsoHide: z.boolean().optional(),
  })
  .strict();
export const historyQuery = paginationQuery.extend({ targetId: id.optional(), userId: id.optional() });
export const appealsQuery = paginationQuery.extend({ status: z.enum(['open', 'decided']).default('open') });
export const appealDecisionSchema = z.object({ decision: z.enum(['upheld', 'overturned']), reason }).strict();
export const escalationsQuery = paginationQuery.extend({ status: z.enum(['open', 'closed']).optional() });

export const createSessionSchema = z
  .object({ groupId: id, doctorId: id, title, description: z.string().trim().max(1000).default(''), startsAt: isoDateTime(), endsAt: isoDateTime() })
  .strict();
export const updateSessionSchema = z
  .object({
    title: title.optional(),
    description: z.string().trim().max(1000).optional(),
    startsAt: isoDateTime().optional(),
    endsAt: isoDateTime().optional(),
    status: z.enum(['cancelled', 'ended']).optional(),
    reason,
  })
  .strict();
export const questionDecisionSchema = z.object({ decision: z.enum(['approved', 'rejected']), reason: reason.max(500) }).strict();
export const staffAnswerSchema = z.object({ body, questionId: id.optional(), onBehalfOfDoctor: z.boolean().default(false) }).strict();

export const staffRoleSchema = z.object({ role: z.enum(COMMUNITY_STAFF_ROLES).nullable(), reason }).strict();
export const shiftSchema = z.object({ adminId: id, startsAt: isoDateTime(), endsAt: isoDateTime() }).strict();
export const rosterQuery = z.object({ from: isoDateTime(), to: isoDateTime() });
export const auditQuery = paginationQuery.extend({
  action: z.string().max(60).optional(),
  adminId: id.optional(),
  targetId: z.string().max(64).optional(),
  from: isoDateTime().optional(),
  to: isoDateTime().optional(),
});
