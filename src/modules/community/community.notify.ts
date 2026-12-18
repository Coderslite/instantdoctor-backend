import { and, desc, eq, isNull } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { appPushTokens, communityNotices } from '../../db/schema/index.js';
import { mailer } from '../../integrations/mailer.js';
import { sendPush } from '../../integrations/push.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { page, type Pagination } from '../../lib/pagination.js';
import { onDutyNow } from './community.flags.js';

/**
 * Tells members and moderators what happened. Members get a notice in the
 * community and a push to their Mama Cares app only: rows in the shared
 * `notifications` table would also show in the live Instant Doctor app.
 * Best effort and in the background, after the change is saved. Push text
 * never quotes a post: it can appear on a locked phone.
 */

export interface Notice {
  kind: (typeof communityNotices.$inferInsert)['kind'];
  title: string;
  body: string;
  /** What the push says; the notice body when omitted. */
  pushBody?: string;
  postId?: string | null;
  sessionId?: string | null;
}

let pending: Promise<void> = Promise.resolve();
/** For tests: wait until queued notices and emails are handed over. */
export const communityNoticesSettled = () => pending;

function inBackground(task: () => Promise<void>) {
  pending = pending.then(task).catch((err: unknown) => logger.error({ err }, 'Community notice failed'));
}

export function notifyMembers(userIds: string[], notice: Notice) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  inBackground(async () => {
    for (const userId of ids) {
      await db.insert(communityNotices).values({
        id: newId(),
        userId,
        kind: notice.kind,
        title: notice.title,
        body: notice.body,
        postId: notice.postId ?? null,
        sessionId: notice.sessionId ?? null,
      });
      const tokens = await db
        .select({ token: appPushTokens.token })
        .from(appPushTokens)
        .where(and(eq(appPushTokens.userId, userId), eq(appPushTokens.app, 'mama_cares')));
      if (!tokens.length) continue;
      await sendPush(
        tokens.map((t) => t.token),
        {
          title: notice.title,
          body: notice.pushBody ?? notice.body,
          data: {
            type: 'community',
            kind: notice.kind,
            ...(notice.postId ? { postId: notice.postId } : {}),
            ...(notice.sessionId ? { sessionId: notice.sessionId } : {}),
          },
        },
      );
    }
  });
}

const RULE_LABELS: Record<string, string> = {
  emergency: 'Possible emergency',
  threat: 'Threat',
  minor: 'Involves a minor',
  self_harm: 'Self-harm',
};

/** Emails whoever is on duty (the team address when nobody is). No post text. */
export function alertModerators(input: { reason: string; groupName: string; targetId: string }) {
  inBackground(async () => {
    const duty = await onDutyNow();
    const to = duty.length ? duty.map((d) => d.email).join(',') : env.COMMUNITY_TEAM_EMAIL;
    const label = RULE_LABELS[input.reason] ?? 'Urgent report';
    await mailer.opsCommunityAlert(to, {
      subject: `[Urgent] [Community] ${label}`,
      title: label,
      intro: 'A moderator needs to look at this now.',
      urgent: true,
      rows: [
        ['Group', input.groupName],
        ['On duty', duty.map((d) => d.name).join(', ') || 'Nobody is on the roster right now'],
      ],
      link: `${env.ADMIN_URL.replace(/\/$/, '')}/community`,
      linkLabel: 'Open the moderation queue',
      at: new Date(),
    });
  });
}

export async function listNotices(userId: string, pagination: Pagination) {
  const items = await db
    .select({
      id: communityNotices.id,
      kind: communityNotices.kind,
      title: communityNotices.title,
      body: communityNotices.body,
      postId: communityNotices.postId,
      sessionId: communityNotices.sessionId,
      readAt: communityNotices.readAt,
      createdAt: communityNotices.createdAt,
    })
    .from(communityNotices)
    .where(eq(communityNotices.userId, userId))
    .orderBy(desc(communityNotices.createdAt), desc(communityNotices.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(items, pagination);
}

export async function markNoticesRead(userId: string) {
  await db
    .update(communityNotices)
    .set({ readAt: new Date() })
    .where(and(eq(communityNotices.userId, userId), isNull(communityNotices.readAt)));
}
