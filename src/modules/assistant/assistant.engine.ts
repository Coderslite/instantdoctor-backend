import { env, isTest } from '../../config/env.js';
import type { AssistantAction, AssistantApp, AssistantCitation, AssistantFeature, AssistantMessageKind } from '../../db/schema/index.js';
import { logger } from '../../lib/logger.js';
import { messagesToday, recordUsage, spendCapReached } from './assistant.budget.js';
import { setConsent } from './assistant.consent.js';
import { citationOf, DIRECT_ANSWER_SCORE, faq, knowledgeStamp, searchKnowledge } from './assistant.knowledge.js';
import { navigationFor } from './assistant.navigation.js';
import { notifyEmergency, notifyMessageWhileWaiting } from './assistant.notify.js';
import { markOutreachReplied } from './assistant.outreach.js';
import { getProvider, type ProviderContent, type ProviderMessage } from './assistant.provider.js';
import { classify, isProblemReport, isThanks, normalize, outputNeedsRefusal, type Classification } from './assistant.rules.js';
import { currentOffer, type Offer } from './assistant.sales.js';
import {
  addMessage,
  conversationFor,
  listMessages,
  ownConversation,
  requestHandoff,
  serializeConversation,
  serializeMessage,
} from './assistant.service.js';
import {
  APP_NAMES,
  DAILY_LIMIT_TEXT,
  DISTRESS_TEXT,
  EMERGENCY_TEXT,
  emergencyActions,
  FALLBACK_TEXT,
  fallbackActions,
  GREETING_TEXT,
  THANKS_TEXT,
  THANKS_WAITING_TEXT,
  HANDOFF_TEXT,
  healthRefusal,
  healthRefusalActions,
  OPT_OUT_TEXT,
} from './assistant.texts.js';
import { runTool, TOOL_DEFINITIONS, type ToolContext } from './assistant.tools.js';

/**
 * Answers one message. Cheapest path first; the model is the last resort:
 *   1. emergency rule (always, even past limits or with a person on the chat);
 *   2. opt-out, health refusal, handoff and greeting rules;
 *   3. a published help article that matches well, or the app's navigation map;
 *   4. the answer cache;
 *   5. the model, within the daily, per-conversation and monthly caps;
 *   6. otherwise the fallback: help articles, feedback and a person.
 */

interface Reply {
  body: string;
  kind: AssistantMessageKind;
  aiGenerated?: boolean;
  citations?: AssistantCitation[];
  actions?: AssistantAction[];
}

// ─── Answer cache (common questions; never answers that used personal data) ──

const CACHE_TTL_MS = 24 * 3_600_000;
const CACHE_MAX = 500;
const answerCache = new Map<string, { reply: Reply; at: number; knowledge: string }>();
const cacheKey = (app: AssistantApp, text: string) => `${app}:${normalize(text).replace(/[^a-z0-9 ]/g, '')}`;
export const clearAnswerCache = () => answerCache.clear();

function cached(app: AssistantApp, text: string): Reply | null {
  const hit = answerCache.get(cacheKey(app, text));
  if (!hit) return null;
  // Older than a day, or remembered before the help articles changed.
  if (Date.now() - hit.at > CACHE_TTL_MS || hit.knowledge !== knowledgeStamp()) {
    answerCache.delete(cacheKey(app, text));
    return null;
  }
  return hit.reply;
}

function remember(app: AssistantApp, text: string, reply: Reply) {
  if (answerCache.size >= CACHE_MAX) answerCache.delete(answerCache.keys().next().value!);
  answerCache.set(cacheKey(app, text), { reply, at: Date.now(), knowledge: knowledgeStamp() });
}

// ─── Model ───────────────────────────────────────────────────────────────────

/** Fixed per app, so the provider can cache it. */
/** The apps show plain text: drop Markdown the model may still use. */
export function plainText(text: string) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[ \t]*[-*][ \t]+/gm, '• ')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export function systemPrompt(app: AssistantApp) {
  const name = APP_NAMES[app];
  const scope =
    app === 'mama_cares'
      ? 'finding your way around the Mama Cares app: profile, appointments and calls, records, tools, the care team, plans and where emergency help is'
      : 'using the Instant Doctor app: booking, payments, refunds, account and sign-in, finding results and prescriptions, pharmacy orders, and chat or video problems';
  return [
    `You are the ${name} app assistant, an automated helper (not a person and not a doctor).`,
    `You only help with ${scope}.`,
    '',
    'Rules you must always follow:',
    `1. Never answer health questions: symptoms, what results or readings mean, medicines, doses, pregnancy care, or what is normal. For any of these reply with exactly: "${healthRefusal(app)}"`,
    '2. Only state facts you got from your tools (help articles, navigation, the user\'s own account). If you do not know, say so and offer a person from the team with request_human_handoff. Never invent prices, refund rules, discounts, timings or policies.',
    '3. Never say a doctor is available, free now or waiting.',
    '4. Do not sell. If asked about plans, explain them from the help articles only, and never mention pregnancy, a health condition or a test result when doing so.',
    '5. If the user asks for a person, is upset, or you cannot fix their problem, call request_human_handoff.',
    '6. Keep replies short: under 80 words, plain words. Plain text only: no Markdown, no asterisks or bold, no headings or tables. For a list, put each item on its own line.',
    'When you use a tool, you may say a brief sentence first. If no tool can express what the user asked for, say so instead of guessing. Do not include internal or system XML tags in your response.',
  ].join('\n');
}

function historyFor(messages: Awaited<ReturnType<typeof listMessages>>): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const m of messages.slice(-12)) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    const text = m.role === 'staff' ? `[Support team]: ${m.body}` : m.body;
    if (out.length === 0 && role !== 'user') continue; // must start with the user
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push({ type: 'text', text });
    else out.push({ role, content: [{ type: 'text', text }] });
  }
  return out;
}

const MAX_TOOL_ROUNDS = 4;

async function askModel(
  ctx: ToolContext,
  feature: AssistantFeature,
  history: ProviderMessage[],
  tokensUsed: number,
): Promise<Reply | null> {
  const provider = getProvider();
  if (!provider) return null;
  if (tokensUsed >= env.ASSISTANT_MAX_CONVERSATION_TOKENS || (await spendCapReached())) return null;
  const messages = [...history];
  let used = tokensUsed;
  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await provider.complete({
        system: systemPrompt(ctx.app),
        messages,
        tools: TOOL_DEFINITIONS,
        maxTokens: env.ASSISTANT_MAX_OUTPUT_TOKENS,
      });
      await recordUsage({
        conversationId: ctx.conversation.id,
        userId: ctx.userId,
        app: ctx.app,
        feature,
        provider: provider.name,
        model: provider.model,
        usage: response.usage,
      });
      used += response.usage.inputTokens + response.usage.outputTokens;
      const text = response.content
        .filter((c): c is Extract<ProviderContent, { type: 'text' }> => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
        .trim();
      if (response.stopReason === 'refusal') return null;
      if (response.stopReason === 'tool_use') {
        const calls = response.content.filter((c): c is Extract<ProviderContent, { type: 'tool_use' }> => c.type === 'tool_use');
        const results: ProviderContent[] = [];
        for (const call of calls) {
          const result = await runTool(call.name, call.input, ctx);
          results.push({ type: 'tool_result', toolUseId: call.id, content: result.content, isError: result.isError });
        }
        messages.push({ role: 'assistant', content: response.content, raw: response.raw });
        messages.push({ role: 'user', content: results });
        if (used >= env.ASSISTANT_MAX_CONVERSATION_TOKENS || (await spendCapReached())) return null;
        continue;
      }
      if (!text) return null;
      if (outputNeedsRefusal(text)) return { body: healthRefusal(ctx.app), kind: 'health_refusal', actions: healthRefusalActions() };
      return { body: plainText(text), kind: 'answer', aiGenerated: true, citations: ctx.citations.slice(0, 3) };
    }
  } catch (err) {
    if (!isTest) logger.warn({ err }, 'Assistant model call failed; using the fallback');
    return null;
  }
  return null;
}

// ─── The pipeline ────────────────────────────────────────────────────────────

async function fallback(app: AssistantApp): Promise<Reply> {
  const articles = await faq(app);
  return {
    body: FALLBACK_TEXT,
    kind: 'fallback',
    citations: articles.map(citationOf),
    actions: [...articles.map((a): AssistantAction => ({ type: 'faq', label: a.title, value: a.slug })), ...fallbackActions()],
  };
}

const featureFor = (app: AssistantApp, c: Classification): AssistantFeature =>
  c.aboutPlans ? 'sales' : app === 'mama_cares' ? 'onboarding' : 'support';

const NAV_QUESTION = /\b(where|how (do|can|should) (i|we)|how to|which (tab|screen|page)|find|open|get to|log|record)\b/;

export async function respond(userId: string, app: AssistantApp, text: string, conversationId?: string, timeZone: string | null = null) {
  const conversation = await conversationFor(userId, app, conversationId);
  const userMessage = await addMessage({ conversationId: conversation.id, role: 'user', body: text });
  await markOutreachReplied(userId);
  const c = classify(text);
  // Waiting for a person: tell the team she wrote again (the email is rate-limited).
  if (conversation.status === 'handoff' && c.intent !== 'emergency')
    notifyMessageWhileWaiting({ userId, app, conversationId: conversation.id });
  let reply: Reply | null = null;
  let offer: Offer | null = null;

  if (c.intent === 'emergency') {
    // Never a model call. No more proactive messages to someone in an emergency.
    await setConsent(userId, 'outreach', false, 'distress', app);
    notifyEmergency({ userId, app, conversationId: conversation.id });
    reply = { body: EMERGENCY_TEXT, kind: 'emergency', actions: emergencyActions() };
  } else if (conversation.mode === 'staff') {
    // A person has taken over: the assistant stays quiet.
    reply = null;
  } else if ((await messagesToday(userId, new Date(), timeZone)) > env.ASSISTANT_DAILY_MESSAGE_LIMIT) {
    const fb = await fallback(app);
    reply = { ...fb, body: DAILY_LIMIT_TEXT, kind: 'limit' };
  } else if (c.intent === 'opt_out') {
    await setConsent(userId, 'outreach', false, 'assistant', app);
    reply = { body: OPT_OUT_TEXT, kind: 'opt_out' };
  } else if (c.intent === 'health') {
    if (c.wantsHuman || c.distress) await requestHandoff(conversation, c.distress ? 'distress' : 'user_request');
    reply = { body: healthRefusal(app), kind: 'health_refusal', actions: healthRefusalActions() };
  } else if (c.intent === 'human' || c.distress || c.complaint) {
    const reason = c.complaint ? 'complaint' : c.distress ? 'distress' : 'user_request';
    await requestHandoff(conversation, reason, text.slice(0, 200));
    reply = { body: c.distress || c.complaint ? DISTRESS_TEXT : HANDOFF_TEXT, kind: 'handoff' };
  } else if (c.intent === 'greeting') {
    // "Thanks" is an acknowledgement, not a new start; while a person is on the way, say so.
    const waiting = conversation.status === 'handoff';
    reply = { body: isThanks(text) ? (waiting ? THANKS_WAITING_TEXT : THANKS_TEXT) : GREETING_TEXT[app], kind: 'text' };
  } else {
    const [top] = await searchKnowledge(app, text, 1);
    const nav = NAV_QUESTION.test(normalize(text)) ? navigationFor(app, text) : null;
    const navAction = (t: NonNullable<typeof nav>): AssistantAction[] =>
      t.route ? [{ type: 'navigate', label: `Open ${t.title}`, value: t.route }] : [];
    if (top && top.score >= DIRECT_ANSWER_SCORE) {
      reply = { body: top.article.body, kind: 'answer', citations: [citationOf(top.article)], actions: nav ? navAction(nav) : [] };
    } else if (nav) {
      reply = { body: nav.steps, kind: 'answer', actions: navAction(nav) };
    } else {
      reply = cached(app, text);
      if (!reply) {
        const ctx: ToolContext = { userId, app, conversation, citations: [], usedAccountData: false, handedOff: false };
        const history = historyFor(await listMessages(conversation.id, 20));
        reply = await askModel(ctx, featureFor(app, c), history, conversation.tokensUsed);
        if (reply && reply.kind === 'answer' && !ctx.usedAccountData && !ctx.handedOff) remember(app, text, reply);
        if (!reply) reply = await fallback(app);
      }
    }
    // Explaining plans is support; an offer card only for those who agreed to marketing (checked inside).
    if (c.aboutPlans) {
      offer = await currentOffer(userId, app);
      if (offer && reply) reply = { ...reply, actions: [...(reply.actions ?? []), { type: 'offer', label: offer.cta.label, value: offer.key }] };
    }
    // Something isn't working: the feedback form and a person are always one tap away.
    if (reply && isProblemReport(text)) {
      const have = new Set((reply.actions ?? []).map((a) => a.type));
      reply = { ...reply, actions: [...(reply.actions ?? []), ...fallbackActions().filter((a) => !have.has(a.type))] };
    }
  }

  // Already waiting for a person: don't offer "talk to a person" again.
  if (reply?.actions?.length) {
    const now = await ownConversation(userId, conversation.id);
    if (now.status === 'handoff') reply = { ...reply, actions: reply.actions.filter((a) => a.type !== 'handoff') };
  }
  const saved = reply
    ? await addMessage({
        conversationId: conversation.id,
        role: 'assistant',
        body: reply.body,
        kind: reply.kind,
        aiGenerated: reply.aiGenerated ?? false,
        citations: reply.citations,
        actions: reply.actions,
      })
    : null;
  const fresh = await conversationFor(userId, app, conversation.id);
  return {
    conversation: serializeConversation(fresh),
    message: serializeMessage(userMessage),
    reply: saved ? serializeMessage(saved) : null,
    offer,
  };
}

// ─── Public help (landing site): rules and articles only, nothing stored ────

export async function answerPublic(text: string) {
  const c = classify(text);
  if (c.intent === 'emergency') return { kind: 'emergency' as const, body: EMERGENCY_TEXT, actions: emergencyActions(), citations: [] };
  if (c.intent === 'health') return { kind: 'health_refusal' as const, body: healthRefusal('web'), actions: [], citations: [] };
  if (c.intent === 'greeting') return { kind: 'text' as const, body: GREETING_TEXT.web, actions: [], citations: [] };
  const hits = await searchKnowledge('web', text, 3);
  const top = hits[0];
  if (top && top.score >= DIRECT_ANSWER_SCORE)
    return { kind: 'answer' as const, body: top.article.body, actions: [], citations: [citationOf(top.article)] };
  const nav = navigationFor('web', text);
  if (nav && NAV_QUESTION.test(normalize(text))) return { kind: 'answer' as const, body: nav.steps, actions: [], citations: [] };
  const articles = hits.length ? hits.map((h) => h.article) : await faq('web');
  return {
    kind: 'fallback' as const,
    body: 'I could not find an exact answer. These help articles may help, or download the app to chat with our team.',
    actions: [],
    citations: articles.map(citationOf),
  };
}
