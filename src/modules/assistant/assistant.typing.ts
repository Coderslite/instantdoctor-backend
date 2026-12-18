import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { assistantConversations, type AssistantApp } from '../../db/schema/index.js';
import { notFound } from '../../lib/errors.js';
import { realtime } from '../../realtime/gateway.js';

/**
 * "Typing…" in the assistant chat, both ways.
 *
 * - The user's app says she is typing (POST every few seconds while she types);
 *   the admin's open chat asks for it (GET …/live every few seconds).
 * - Staff typing in the admin is sent to her app as the `assistant:typing`
 *   socket event.
 *
 * Kept in memory only, never stored: a signal lasts TYPING_MS unless it is
 * repeated, so a closed app or tab clears itself. With more than one server
 * process, a user's signal is only seen by the process that took it; the
 * worst case is a missing "typing…", never a wrong message.
 */

export const TYPING_MS = 6_000;
export const typingSchema = z.object({ typing: z.boolean().default(true) }).strict();

const userTypingUntil = new Map<string, number>();

function prune(now: number) {
  if (userTypingUntil.size < 1000) return;
  for (const [id, until] of userTypingUntil) if (until <= now) userTypingUntil.delete(id);
}

export function setUserTyping(conversationId: string, typing: boolean, now = Date.now()) {
  prune(now);
  if (typing) userTypingUntil.set(conversationId, now + TYPING_MS);
  else userTypingUntil.delete(conversationId);
}

export function userIsTyping(conversationId: string, now = Date.now()) {
  const until = userTypingUntil.get(conversationId);
  return until !== undefined && until > now;
}

/** Clears the signal once her message arrives, so "typing…" never outlives it. */
export const userSent = (conversationId: string) => userTypingUntil.delete(conversationId);

async function conversationFor(id: string) {
  const [row] = await db
    .select({ id: assistantConversations.id, userId: assistantConversations.userId, app: assistantConversations.app, lastMessageAt: assistantConversations.lastMessageAt })
    .from(assistantConversations)
    .where(eq(assistantConversations.id, id));
  if (!row) throw notFound('Conversation');
  return row;
}

/** For the admin's open chat: is she typing, and has a new message arrived since? */
export async function liveState(conversationId: string, now = Date.now()) {
  const conversation = await conversationFor(conversationId);
  return { userTyping: userIsTyping(conversationId, now), lastMessageAt: conversation.lastMessageAt };
}

/** Staff typing in the admin: shown in her app as "<team> is typing…". */
export async function staffTyping(conversationId: string, typing: boolean) {
  const conversation = await conversationFor(conversationId);
  realtime.toUser(conversation.userId, 'assistant:typing', {
    conversationId,
    app: conversation.app as AssistantApp,
    from: 'staff',
    typing,
    expiresInMs: TYPING_MS,
  });
  return { typing };
}
