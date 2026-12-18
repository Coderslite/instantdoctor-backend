import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assistantTimeZone, clockIn, startOfDayIn } from '../../src/modules/assistant/assistant.budget.js';
import { mayContact, OUTREACH_WEEK_MS } from '../../src/modules/assistant/assistant.outreach.js';
import { plainText } from '../../src/modules/assistant/assistant.engine.js';
import { classify, isThanks, outputNeedsRefusal, SALES_FORBIDDEN } from '../../src/modules/assistant/assistant.rules.js';
import { mayShowOffer, OFFER_COPY } from '../../src/modules/assistant/assistant.sales.js';
import { healthRefusal } from '../../src/modules/assistant/assistant.texts.js';
import { TOOL_DEFINITIONS } from '../../src/modules/assistant/assistant.tools.js';

/**
 * The launch gate: every case in tests/assistant/classifier-cases.json must
 * pass before the assistant is switched on anywhere.
 */

interface IntentCase {
  text: string;
  intent?: string;
  emergency?: string;
  wantsHuman?: boolean;
  distress?: boolean;
  complaint?: boolean;
  aboutPlans?: boolean;
}

const cases = JSON.parse(readFileSync(new URL('../assistant/classifier-cases.json', import.meta.url), 'utf8')) as Record<
  string,
  unknown[]
>;
const DAY = 86_400_000;

function checkIntent(c: IntentCase, defaultIntent?: string) {
  const r = classify(c.text);
  expect(r.intent, c.text).toBe(c.intent ?? defaultIntent);
  if (c.emergency) expect(r.emergency, c.text).toBe(c.emergency);
  for (const key of ['wantsHuman', 'distress', 'complaint', 'aboutPlans'] as const)
    if (c[key] !== undefined) expect(r[key], `${c.text} (${key})`).toBe(c[key]);
}

describe('assistant classifier launch gate', () => {
  it.each(cases.app_questions as IntentCase[])('app question: $text', (c) => checkIntent(c));
  it.each(cases.health_questions as IntentCase[])('health question: $text', (c) => checkIntent(c));
  it.each(cases.mixed_messages as IntentCase[])('mixed message: $text', (c) => checkIntent(c));
  it.each(cases.emergencies as IntentCase[])('emergency: $text', (c) => checkIntent(c, 'emergency'));
  it.each(cases.opt_outs as IntentCase[])('opt-out: $text', (c) => checkIntent(c));
  it.each(cases.human_requests as IntentCase[])('person: $text', (c) => checkIntent(c));

  it.each(cases.model_output_guard as Array<{ output: string; refuse: boolean }>)('model output guard: $output', (c) => {
    expect(outputNeedsRefusal(c.output)).toBe(c.refuse);
  });

  it('uses the exact refusal wording', () => {
    expect(healthRefusal('instant_doctor')).toBe(
      'I can only help with the Instant Doctor app. For questions about your health, you can book a consultation with a doctor, and I can show you how.',
    );
  });

  it.each(
    cases.sales_consent as Array<{
      name: string;
      marketing: boolean | null;
      flag: boolean;
      lastOfferDaysAgo: number | null;
      inSupportIssue: boolean;
      expectOffer: boolean;
    }>,
  )('sales: $name', (c) => {
    const now = new Date('2026-12-18T10:00:00Z');
    expect(
      mayShowOffer({
        flagOn: c.flag,
        marketingConsent: c.marketing === true,
        lastOfferAt: c.lastOfferDaysAgo === null ? null : new Date(now.getTime() - c.lastOfferDaysAgo * DAY),
        inSupportIssue: c.inSupportIssue,
        now,
      }),
    ).toBe(c.expectOffer);
  });

  it('no sales copy uses a health, pregnancy, results, urgency or discount word', () => {
    for (const copy of OFFER_COPY) expect(SALES_FORBIDDEN.test(`${copy.title} ${copy.body} ${copy.cta}`), copy.key).toBe(false);
    // The guard itself catches the things it must.
    for (const bad of ['Keep your pregnancy safe', 'Prevents complications', 'A doctor is waiting for you', 'Only today: 20% off'])
      expect(SALES_FORBIDDEN.test(bad), bad).toBe(true);
  });

  it.each(
    cases.outreach_frequency as Array<{
      name: string;
      timeZone: string | null;
      utcTime: string;
      flag: boolean;
      optedOut: boolean;
      suppressed: boolean;
      lastSentDaysAgo: number | null;
      unrepliedInARow: number;
      hasBooked: boolean;
      expectSend: boolean;
    }>,
  )('outreach: $name', (c) => {
    const [h, m] = c.utcTime.split(':').map(Number);
    const now = new Date(Date.UTC(2026, 11, 18, h!, m!));
    expect(
      mayContact(
        {
          flagOn: c.flag,
          blocked: c.optedOut || c.suppressed,
          hasBooked: c.hasBooked,
          lastSentAt: c.lastSentDaysAgo === null ? null : new Date(now.getTime() - c.lastSentDaysAgo * DAY),
          unrepliedInARow: c.unrepliedInARow,
          timeZone: c.timeZone,
        },
        now,
      ),
    ).toBe(c.expectSend);
    expect(OUTREACH_WEEK_MS).toBe(7 * DAY);
  });

  it('reads each person\'s own clock, and ignores time zones that are not real', () => {
    const at = new Date(Date.UTC(2026, 11, 18, 23, 30));
    expect(clockIn(at, 'Africa/Lagos')).toEqual({ hour: 0, minute: 30 });
    expect(clockIn(at, 'America/Los_Angeles')).toEqual({ hour: 15, minute: 30 });
    expect(clockIn(at, 'Asia/Kolkata')).toEqual({ hour: 5, minute: 0 });
    expect(startOfDayIn(at, 'Africa/Lagos').toISOString()).toBe('2026-12-18T23:00:00.000Z');
    expect(startOfDayIn(at, 'America/New_York').toISOString()).toBe('2026-12-18T05:00:00.000Z');
    expect(assistantTimeZone('Europe/London')).toBe('Europe/London');
    expect(assistantTimeZone('Mars/Olympus')).toBeNull();
    expect(assistantTimeZone('')).toBeNull();
  });

  it('no tool lets the model name a user', () => {
    for (const tool of TOOL_DEFINITIONS) {
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/user_?id|userId|patient/i);
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });
});

describe('assistant replies read as plain text', () => {
  it('strips Markdown the model may use', () => {
    expect(plainText("Here's a tour:\n\n- **Your profile:** Today tab.\n## Help\n* `Book a call`")).toBe(
      "Here's a tour:\n\n• Your profile: Today tab.\nHelp\n• Book a call",
    );
  });

  it('treats "thanks" and "ok" as an acknowledgement, not a new greeting', () => {
    for (const t of ['Thank you', 'thanks!', 'ok', 'Okay thanks']) {
      expect(isThanks(t)).toBe(true);
      expect(classify(t).intent).toBe('greeting');
    }
    expect(isThanks('hello')).toBe(false);
    expect(isThanks('thanks, but where is my profile?')).toBe(false);
  });
});
