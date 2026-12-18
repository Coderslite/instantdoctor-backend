import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { databaseConfig, db } from '../../db/client.js';
import { users, type AssistantApp } from '../../db/schema/index.js';
import { conflict, notFound } from '../../lib/errors.js';
import { getAssistantFlags } from './assistant.flags.js';
import { checkInBlockers, greetingBlockers, sendTestCheckIn, sendTestGreeting } from './assistant.outreach.js';
import { offerKeysFor, testOffer } from './assistant.sales.js';
import { addMessage, conversationFor, emitToUser } from './assistant.service.js';
import { AUTOMATED_LABEL } from './assistant.texts.js';

/**
 * Admin test tools (ASSISTANT_TEST_TOOLS=true, never against the live
 * database): send one proactive message to one account now, skipping the
 * timing and consent rules, so the team can see it in the app. Each result
 * also says, in plain words, what would normally stop it right now.
 */

export const TEST_SENDS = ['mama_cares_check_in', 'mama_cares_offer', 'instant_doctor_greeting', 'instant_doctor_offer'] as const;
export type TestSend = (typeof TEST_SENDS)[number];

export const testSendSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(255),
    kind: z.enum(TEST_SENDS).default('mama_cares_check_in'),
    /** Which offer, for an app with more than one (Instant Doctor: family_care or consultation). */
    offer: z.string().trim().max(40).optional(),
  })
  .strict();

const appOf = (kind: TestSend): AssistantApp => (kind.startsWith('mama_cares') ? 'mama_cares' : 'instant_doctor');

export function testToolsAvailable() {
  return env.ASSISTANT_TEST_TOOLS && databaseConfig.target !== 'live';
}

export interface TestSendResult {
  sent: true;
  kind: TestSend;
  conversationId: string;
  /** Whether a push notification went out with it. */
  pushed: boolean;
  /** What would normally stop this message right now (empty: nothing). */
  normallyBlockedBy: string[];
  /** Where to look in the app. */
  where: string;
}

export async function sendTest(input: z.infer<typeof testSendSchema>): Promise<TestSendResult> {
  if (!testToolsAvailable()) throw notFound('Route');
  const app = appOf(input.kind);
  const flags = await getAssistantFlags();
  if (app === 'mama_cares' ? !flags.mama_cares_assistant : !flags.assistant)
    throw conflict('ASSISTANT_OFF', `Turn on the ${app === 'mama_cares' ? 'Mama Cares assistant' : 'Assistant'} in Switches first.`);
  const [account] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, input.email));
  if (!account || account.role !== 'user') throw notFound('Patient account with that email');
  const userId = account.id;

  switch (input.kind) {
    case 'mama_cares_check_in': {
      const normallyBlockedBy = await checkInBlockers(userId);
      const { conversationId, pushed } = await sendTestCheckIn(userId);
      return {
        sent: true,
        kind: input.kind,
        conversationId,
        pushed,
        normallyBlockedBy,
        where: pushed ? 'Mama Cares: a notification, and App help.' : 'Mama Cares: App help (no push token from the Mama Cares app on this account yet).',
      };
    }
    case 'instant_doctor_greeting': {
      const normallyBlockedBy = await greetingBlockers(userId);
      const { conversationId, pushed } = await sendTestGreeting(userId);
      return {
        sent: true,
        kind: input.kind,
        conversationId,
        pushed,
        normallyBlockedBy,
        where: pushed ? 'Instant Doctor: a notification, and the assistant chat.' : 'Instant Doctor: the assistant chat (no push token on this account).',
      };
    }
    case 'mama_cares_offer':
    case 'instant_doctor_offer': {
      const keys = offerKeysFor(app);
      if (input.offer && !keys.includes(input.offer)) throw notFound(`Offer "${input.offer}" (choose ${keys.join(' or ')})`);
      const test = await testOffer(userId, app, input.offer);
      if (!test) throw conflict('NO_PRICE', 'There is no price to offer: set up the plan or consultation prices first.');
      const { offer, normallyBlockedBy } = test;
      // Offers appear in the chat, under an answer about plans; never as a push.
      const conversation = await conversationFor(userId, app);
      const message = await addMessage({
        conversationId: conversation.id,
        role: 'assistant',
        kind: 'offer',
        body: `${AUTOMATED_LABEL}: ${offer.title}. ${offer.body}`,
        actions: [{ type: 'offer', label: offer.cta.label, value: offer.key }],
      });
      emitToUser(userId, message, app);
      return {
        sent: true,
        kind: input.kind,
        conversationId: conversation.id,
        pushed: false,
        normallyBlockedBy,
        where: `${app === 'mama_cares' ? 'Mama Cares: App help' : 'Instant Doctor: the assistant chat'}. Offers never send a notification. In real use the offer button appears under an answer when they ask about plans.`,
      };
    }
  }
}
