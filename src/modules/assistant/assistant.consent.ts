import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import {
  ASSISTANT_APPS,
  assistantConsentFlags,
  type AssistantApp,
  type ConsentKind,
  type ConsentSource,
} from '../../db/schema/index.js';
import { newId } from '../../lib/ids.js';

/**
 * Consent is an append-only history: the latest row of each kind is the
 * current answer, so a withdrawal takes effect on the very next request and
 * the trail of who agreed to what, when, is kept.
 */

export interface ConsentState {
  granted: boolean;
  source: ConsentSource;
  at: Date;
}

export async function latestConsent(userId: string, kind: ConsentKind): Promise<ConsentState | null> {
  const [row] = await db
    .select()
    .from(assistantConsentFlags)
    .where(and(eq(assistantConsentFlags.userId, userId), eq(assistantConsentFlags.kind, kind)))
    .orderBy(desc(assistantConsentFlags.createdAt), desc(assistantConsentFlags.id))
    .limit(1);
  return row ? { granted: row.granted, source: row.source, at: row.createdAt } : null;
}

/** Marketing is opt-in: no answer means no. */
export const hasMarketingConsent = async (userId: string) => (await latestConsent(userId, 'marketing'))?.granted === true;

/** Outreach is opt-out: no answer means allowed, unless they opted out, complained or were distressed. */
export const outreachBlocked = async (userId: string) => (await latestConsent(userId, 'outreach'))?.granted === false;

export async function setConsent(
  userId: string,
  kind: ConsentKind,
  granted: boolean,
  source: ConsentSource,
  app: AssistantApp | null = null,
) {
  const current = await latestConsent(userId, kind);
  // Same answer again: nothing to record. A block for distress or a complaint is never lifted by the assistant.
  if (current && current.granted === granted) return current;
  if (kind === 'outreach' && granted && current && (current.source === 'distress' || current.source === 'complaint') && source !== 'admin')
    return current;
  const createdAt = new Date(Math.max(Date.now(), (current?.at.getTime() ?? 0) + 1));
  await db.insert(assistantConsentFlags).values({ id: newId(), userId, kind, granted, source, app, createdAt });
  return { granted, source, at: createdAt };
}

const view = (s: ConsentState | null) => (s ? { granted: s.granted, at: s.at, source: s.source } : null);

export async function getConsents(userId: string) {
  const [marketing, surveyContact, outreach] = await Promise.all([
    latestConsent(userId, 'marketing'),
    latestConsent(userId, 'survey_contact'),
    latestConsent(userId, 'outreach'),
  ]);
  return {
    marketing: view(marketing),
    surveyContact: view(surveyContact),
    /** Whether the assistant may start conversations (in-app, then push). */
    outreach: { allowed: outreach?.granted !== false, at: outreach?.at ?? null },
  };
}

export const updateConsentSchema = z
  .object({
    app: z.enum(ASSISTANT_APPS).default('instant_doctor'),
    /** Where the answer was given; `signup` only from the sign-up screen. */
    source: z.enum(['signup', 'settings', 'assistant']).default('settings'),
    marketing: z.boolean().optional(),
    surveyContact: z.boolean().optional(),
    outreach: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.marketing !== undefined || v.surveyContact !== undefined || v.outreach !== undefined, 'Nothing to change');

export async function updateConsents(userId: string, input: z.infer<typeof updateConsentSchema>) {
  if (input.marketing !== undefined) await setConsent(userId, 'marketing', input.marketing, input.source, input.app);
  if (input.surveyContact !== undefined) await setConsent(userId, 'survey_contact', input.surveyContact, input.source, input.app);
  if (input.outreach !== undefined) await setConsent(userId, 'outreach', input.outreach, input.source, input.app);
  return getConsents(userId);
}
