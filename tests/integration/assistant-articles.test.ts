import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
});

import { closeDatabase, db } from '../../src/db/client.js';
import * as s from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { PRODUCT_ARTICLES } from '../../src/modules/assistant/assistant.articles.js';
import { clearAnswerCache } from '../../src/modules/assistant/assistant.engine.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import {
  articleInputSchema,
  clearKnowledgeCache,
  DIRECT_ANSWER_SCORE,
  searchKnowledge,
} from '../../src/modules/assistant/assistant.knowledge.js';
import { setProviderForTests } from '../../src/modules/assistant/assistant.provider.js';
import { classify, outputNeedsRefusal } from '../../src/modules/assistant/assistant.rules.js';
import { api, auth, createUser, resetDatabase } from '../helpers.js';

/** The product help articles: valid, free of health advice, and found by the questions people ask. */

afterAll(() => closeDatabase());

async function publishAll() {
  for (const a of PRODUCT_ARTICLES)
    await db.insert(s.assistantKnowledgeArticles).values({
      id: newId(),
      ...a,
      status: 'published',
      reviewerName: 'Product reviewer',
      reviewedAt: new Date(),
      publishedAt: new Date(),
    });
  clearKnowledgeCache();
}

beforeEach(async () => {
  await resetDatabase();
  clearAnswerCache();
  clearKnowledgeCache();
  setProviderForTests(null);
  await setAssistantFlags({ assistant: true, outreach: false, sales: false, mama_cares_assistant: true });
});

describe('product articles: content', () => {
  it('are valid admin articles with unique slugs', () => {
    const slugs = PRODUCT_ARTICLES.map((a) => a.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const a of PRODUCT_ARTICLES) expect(() => articleInputSchema.parse(a), a.slug).not.toThrow();
  });

  it('never read as health advice, so they can be published', () => {
    for (const a of PRODUCT_ARTICLES) expect(outputNeedsRefusal(`${a.title}. ${a.body}`), a.slug).toBe(false);
  });

  it('give no prices', () => {
    for (const a of PRODUCT_ARTICLES) expect(a.body, a.slug).not.toMatch(/[₦$£€]\s?\d|\b(ngn|usd)\s?\d/i);
  });

  it('cover every part of both apps', () => {
    const mama = PRODUCT_ARTICLES.filter((a) => a.scope === 'mama_cares').map((a) => a.slug);
    const doc = PRODUCT_ARTICLES.filter((a) => a.scope === 'instant_doctor').map((a) => a.slug);
    for (const part of ['after-birth', 'today-tab', 'weekly-guide', 'pregnancy-tab', 'birth-prep', 'doctor-tab', 'message-doctor', 'book-call', 'joining-calls', 'health-tab', 'log-reading', 'daily-check-in', 'medicines', 'documents', 'kick-counter', 'contraction-timer', 'help-button', 'care-summary', 'profile', 'privacy', 'subscription', 'sign-in', 'app-help'])
      expect(mama).toContain(`mc-${part}`);
    for (const part of ['book-consultation', 'find-doctor', 'appointments', 'chat-doctor', 'video-voice-calls', 'payments', 'payment-problems', 'prescriptions', 'pharmacy', 'orders', 'lab-results', 'my-care-place', 'medication-tracker', 'family-care', 'hmo', 'referrals', 'health-tips', 'profile', 'sign-in', 'app-lock', 'help-support', 'policies'])
      expect(doc).toContain(`id-${part}`);
  });
});

const MAMA_QUESTIONS: Array<[string, string]> = [
  ['Does this app have post natal features?', 'mc-after-birth'],
  ['does the app have postnatal care', 'mc-after-birth'],
  ['what about after the baby is born', 'mc-after-birth'],
  ['is there postpartum support', 'mc-after-birth'],
  ['where is the newborn feeding log', 'mc-after-birth'],
  ['What features does Mama Cares have?', 'mc-features-overview'],
  ['How can I check my baby kick count', 'mc-kick-counter'],
  ['where is the contraction timer', 'mc-contraction-timer'],
  ['how do I book a call with my doctor', 'mc-book-call'],
  ['how do I cancel my call', 'mc-manage-call'],
  ['how do I change my due date', 'mc-due-date'],
  ['where is the hospital bag checklist', 'mc-birth-prep'],
  ['how do I add a blood pressure reading', 'mc-log-reading'],
  ['how much is Mama Cares Plus', 'mc-subscription'],
  ['how do I delete my account', 'mc-privacy'],
  ['how do I share my care summary', 'mc-care-summary'],
  ['how do I message my doctor', 'mc-message-doctor'],
  ['where do I find my scan report', 'mc-documents'],
  ['how do I add an emergency contact', 'mc-emergency-contacts'],
  ['how do I turn on dark mode', 'mc-settings'],
  ['I forgot my password', 'mc-sign-in'],
  ['where is the weekly guide', 'mc-weekly-guide'],
  ['how do I log my mood', 'mc-daily-check-in'],
  ['how do I request a refill', 'mc-medicines'],
  ['where is the red help button', 'mc-help-button'],
];

const DOCTOR_QUESTIONS: Array<[string, string]> = [
  ['What features does Instant Doctor have?', 'id-features-overview'],
  ['how do I book a consultation', 'id-book-consultation'],
  ['my payment failed', 'id-payment-problems'],
  ['where is my order', 'id-orders'],
  ['how do I upload my lab results', 'id-lab-results'],
  ['how do I link my HMO', 'id-hmo'],
  ['how do I add family members', 'id-family-care'],
  ['how do I set medication reminders', 'id-medication-tracker'],
  ['how do I order my prescription', 'id-prescriptions'],
  ['how do I refer a friend', 'id-referrals'],
  ['video call not connecting', 'id-video-voice-calls'],
  ['I forgot my PIN', 'id-app-lock'],
  ['what is the cancellation policy', 'id-policies'],
  ['how do I contact support', 'id-help-support'],
  ['how do I change my delivery address', 'id-delivery-address'],
  ['where are health tips', 'id-health-tips'],
];

describe('product articles: search', () => {
  it.each(MAMA_QUESTIONS)('Mama Cares: "%s" finds %s', async (question, slug) => {
    await publishAll();
    expect(classify(question).intent, question).not.toMatch(/health|emergency/);
    const [top] = await searchKnowledge('mama_cares', question, 1);
    expect(top?.article.slug).toBe(slug);
    expect(top!.score).toBeGreaterThanOrEqual(DIRECT_ANSWER_SCORE);
  });

  it.each(DOCTOR_QUESTIONS)('Instant Doctor: "%s" finds %s', async (question, slug) => {
    await publishAll();
    expect(classify(question).intent, question).not.toMatch(/health|emergency/);
    const [top] = await searchKnowledge('instant_doctor', question, 1);
    expect(top?.article.slug).toBe(slug);
    expect(top!.score).toBeGreaterThanOrEqual(DIRECT_ANSWER_SCORE);
  });

  it('keeps each app to its own articles', async () => {
    await publishAll();
    for (const h of await searchKnowledge('mama_cares', 'how do I book a consultation with HMO cover', 10)) expect(h.article.scope).not.toBe('instant_doctor');
    for (const h of await searchKnowledge('instant_doctor', 'postnatal kick counter', 10)) expect(h.article.scope).not.toBe('mama_cares');
  });

  it('answers the postnatal question in Mama Cares from the article, with no model call', async () => {
    await publishAll();
    const user = await createUser();
    const res = await api()
      .post('/api/v1/assistant/messages')
      .set(auth(user.token))
      .send({ app: 'mama_cares', text: 'Does this app have post natal features?' });
    expect(res.status).toBe(201);
    expect(res.body.reply.body).toContain('After birth');
    expect(res.body.reply.citations[0].slug).toBe('mc-after-birth');
  });

  it('forgets remembered model answers once the published articles change', async () => {
    const usage = { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let calls = 0;
    setProviderForTests({
      name: 'fake',
      model: 'fake-small',
      complete: async () => {
        calls++;
        return { content: [{ type: 'text', text: 'I could not find anything about that.' }], stopReason: 'end', usage };
      },
    });
    const user = await createUser();
    const ask = () => api().post('/api/v1/assistant/messages').set(auth(user.token)).send({ app: 'mama_cares', text: 'anything new lately?' });
    await ask();
    await ask();
    expect(calls).toBe(1); // remembered
    await publishAll();
    await ask();
    expect(calls).toBe(2); // the articles changed, so the model is asked again
  });
});
