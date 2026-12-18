import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { appPushTokens, PUSH_PLATFORMS, PUSH_TOKEN_APPS, users, type AssistantApp } from '../../db/schema/index.js';
import { sendPush } from '../../integrations/push.js';
import { newId } from '../../lib/ids.js';

/**
 * Push notifications for assistant messages the person isn't waiting on: a
 * reply from the team, or a check-in. (Answers to their own questions come
 * back in the open chat, so they get no push.)
 *
 * Instant Doctor uses the existing users.fcm_token. Mama Cares registers its
 * own token in app_push_tokens and never writes users.fcm_token, so it can't
 * take over the live app's appointment, order and payment pushes.
 */

export const registerPushTokenSchema = z
  .object({
    app: z.enum(PUSH_TOKEN_APPS),
    token: z.string().trim().min(20).max(512),
    platform: z.enum(PUSH_PLATFORMS),
  })
  .strict();

export const removePushTokenSchema = z.object({ token: z.string().trim().min(20).max(512) }).strict();

/** Saves this device's token for the signed-in person. A device that changes account moves with it. */
export async function registerPushToken(userId: string, input: z.infer<typeof registerPushTokenSchema>) {
  const [existing] = await db.select({ id: appPushTokens.id }).from(appPushTokens).where(eq(appPushTokens.token, input.token));
  if (existing)
    await db
      .update(appPushTokens)
      .set({ userId, app: input.app, platform: input.platform, updatedAt: new Date() })
      .where(eq(appPushTokens.id, existing.id));
  else await db.insert(appPushTokens).values({ id: newId(), userId, ...input });
  return { registered: true };
}

/** On sign-out: this device stops getting her pushes. */
export async function removePushToken(userId: string, token: string) {
  await db.delete(appPushTokens).where(and(eq(appPushTokens.userId, userId), eq(appPushTokens.token, token)));
  return { removed: true };
}

async function tokensFor(userId: string, app: AssistantApp): Promise<string[]> {
  if (app === 'mama_cares') {
    const rows = await db
      .select({ token: appPushTokens.token })
      .from(appPushTokens)
      .where(and(eq(appPushTokens.userId, userId), eq(appPushTokens.app, 'mama_cares')));
    return rows.map((r) => r.token);
  }
  if (app === 'instant_doctor') {
    const [user] = await db.select({ token: users.fcmToken }).from(users).where(eq(users.id, userId));
    return user?.token ? [user.token] : [];
  }
  return [];
}

const TITLES: Record<'staff' | 'assistant', Record<'instant_doctor' | 'mama_cares', string>> = {
  staff: { instant_doctor: 'Instant Doctor team', mama_cares: 'Mama Cares team' },
  assistant: { instant_doctor: 'Instant Doctor assistant (automated)', mama_cares: 'Mama Cares assistant (automated)' },
};

/** The first words of the message, without the "Automated assistant:" label the title already gives. */
export const pushPreview = (body: string) => {
  const text = body.replace(/^Automated assistant:\s*/, '').replace(/\s+/g, ' ').trim();
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
};

/** Best effort: a failed push never fails the message. */
export async function pushAssistantMessage(
  userId: string,
  app: AssistantApp,
  message: { id: string; conversationId: string; role: 'staff' | 'assistant'; body: string },
): Promise<boolean> {
  if (app === 'web') return false;
  const tokens = await tokensFor(userId, app);
  if (tokens.length === 0) return false;
  await sendPush(tokens, {
    title: TITLES[message.role][app],
    body: pushPreview(message.body),
    data: { type: 'assistant', app, conversationId: message.conversationId, messageId: message.id },
  });
  return true;
}
