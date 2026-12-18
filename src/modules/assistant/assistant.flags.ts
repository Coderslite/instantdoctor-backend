import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { env, isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { appSettings, type AssistantApp } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';

/**
 * Runtime switches for the assistant, stored in `app_settings` under their own
 * key (no migration; GET /settings is untouched). Admins flip them without a
 * deploy. ASSISTANT_ENABLED=false in the environment turns everything off.
 */
export const ASSISTANT_FLAGS_KEY = 'assistant_flags';

export const assistantFlagsSchema = z.object({
  /** The Instant Doctor assistant chat, survey and landing help widget. */
  assistant: z.boolean().default(false),
  /** Proactive messages (in-app greeting, then push) to users who have not booked. */
  outreach: z.boolean().default(false),
  /** Plan offers, only for users who gave marketing consent. */
  sales: z.boolean().default(false),
  /** The Mama Cares onboarding guide, help chat and feedback prompt. */
  mama_cares_assistant: z.boolean().default(false),
});
export type AssistantFlags = z.infer<typeof assistantFlagsSchema>;
export type AssistantFlag = keyof AssistantFlags;

// No defaults here: a change names only the switches it changes, and the rest keep their value.
// (`.partial()` on the schema above would fill every missing switch with its `false` default.)
export const updateAssistantFlagsSchema = z
  .object({
    assistant: z.boolean().optional(),
    outreach: z.boolean().optional(),
    sales: z.boolean().optional(),
    mama_cares_assistant: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one flag is required');

const ALL_OFF: AssistantFlags = assistantFlagsSchema.parse({});
const CACHE_MS = isTest ? 0 : 15_000;
let cache: { value: AssistantFlags; at: number } | null = null;

export const assistantKillSwitchOn = () => !env.ASSISTANT_ENABLED;

export async function getAssistantFlags(): Promise<AssistantFlags> {
  if (assistantKillSwitchOn()) return ALL_OFF;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, ASSISTANT_FLAGS_KEY)).limit(1);
  const parsed = assistantFlagsSchema.safeParse(row?.value ?? {});
  const value = parsed.success ? parsed.data : ALL_OFF;
  cache = { value, at: Date.now() };
  return value;
}

export async function setAssistantFlags(patch: Partial<AssistantFlags>): Promise<AssistantFlags> {
  const next = { ...(await getAssistantFlags()), ...patch };
  await db
    .insert(appSettings)
    .values({ key: ASSISTANT_FLAGS_KEY, value: next })
    .onDuplicateKeyUpdate({ set: { value: next } });
  cache = null;
  return getAssistantFlags();
}

/** The flag that switches the assistant on for an app. */
export const flagForApp = (app: AssistantApp): AssistantFlag => (app === 'mama_cares' ? 'mama_cares_assistant' : 'assistant');

export async function appEnabled(app: AssistantApp) {
  return (await getAssistantFlags())[flagForApp(app)];
}

export const assistantDisabled = () => new AppError(404, 'FEATURE_DISABLED', 'This feature is not available');

/** 404 FEATURE_DISABLED unless the kill-switch is off and (when given) the flag is on. */
export const requireAssistantEnabled =
  (flag?: AssistantFlag) => async (_req: Request, _res: Response, next: NextFunction) => {
    if (assistantKillSwitchOn()) throw assistantDisabled();
    if (flag && !(await getAssistantFlags())[flag]) throw assistantDisabled();
    next();
  };
