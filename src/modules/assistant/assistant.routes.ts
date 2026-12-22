import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env, isTest } from '../../config/env.js';
import { ASSISTANT_APPS, FEEDBACK_SOURCES, type AssistantApp } from '../../db/schema/index.js';
import { parse } from '../../lib/validation.js';
import { authenticateAdmin, currentAdmin } from '../../middleware/authenticate-admin.js';
import { authenticate, currentUser, requireRole } from '../../middleware/authenticate.js';
import * as admin from './assistant.admin.js';
import { getConsents, updateConsents, updateConsentSchema } from './assistant.consent.js';
import { answerPublic, respond } from './assistant.engine.js';
import {
  appEnabled,
  assistantDisabled,
  assistantKillSwitchOn,
  getAssistantFlags,
  requireAssistantEnabled,
  setAssistantFlags,
  updateAssistantFlagsSchema,
} from './assistant.flags.js';
import * as kb from './assistant.knowledge.js';
import * as testtools from './assistant.testtools.js';
import * as typing from './assistant.typing.js';
import * as push from './assistant.push.js';
import { MAMA_CARES_ONBOARDING, navigationFor } from './assistant.navigation.js';
import { assistantTimeZone } from './assistant.budget.js';
import { inAppGreeting, mamaCaresCheckIn, outreachState, rememberTimeZone } from './assistant.outreach.js';
import { currentOffer, respondToOffer } from './assistant.sales.js';
import * as service from './assistant.service.js';
import { HANDOFF_TEXT } from './assistant.texts.js';
import { requireFeature } from '../maternal/maternal.plan.js';
import { getMyAccountStatus } from './assistant.tools.js';

/**
 * The assistant, mounted at /assistant and /admin/assistant: new prefixes, so
 * no existing route changes. Off unless ASSISTANT_ENABLED=true and the app's
 * runtime flag is on. Consent and "delete my data" always work for a
 * signed-in user, so withdrawing is never blocked by a switch.
 */
export const assistantRouter = Router();

const appSchema = z.enum(ASSISTANT_APPS).exclude(['web']);
const appQuery = z.object({ app: appSchema.default('instant_doctor') });

const perUser = (limit: number) =>
  rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => isTest,
    keyGenerator: (req) => req.auth?.userId ?? 'anonymous',
  });
const publicLimiter = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => isTest });

/**
 * The person's time zone from their app (X-Timezone, an IANA name), so quiet
 * hours and the daily limit follow their own clock. Kept for later pushes.
 */
const userZone = async (req: Request, res: Response, next: NextFunction) => {
  const timeZone = assistantTimeZone(req.get('x-timezone'));
  res.locals.timeZone = timeZone;
  if (timeZone && req.auth?.userId) await rememberTimeZone(req.auth.userId, timeZone);
  next();
};
const zoneOf = (res: Response) => (res.locals.timeZone as string | null | undefined) ?? null;

const user = [authenticate, requireRole('user'), userZone];

/** 404 unless the assistant is on for the app named in the query or body. */
const requireApp = async (req: Request, _res: Response, next: NextFunction) => {
  const raw = (req.method === 'GET' ? req.query.app : (req.body as { app?: unknown } | undefined)?.app) ?? 'instant_doctor';
  const app = appSchema.safeParse(raw);
  if (assistantKillSwitchOn() || !app.success || !(await appEnabled(app.data))) throw assistantDisabled();
  next();
};

/** Public: what is switched on. Always answers. */
assistantRouter.get('/config', async (_req, res) => {
  const flags = await getAssistantFlags();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    enabled: flags.assistant,
    mamaCares: flags.mama_cares_assistant,
    outreach: flags.outreach,
    sales: flags.sales,
    /** Shown in the chat so users know it's automated and what it won't do. */
    disclaimer: 'Automated assistant. It helps with the app only and cannot give medical advice.',
    dailyMessageLimit: env.ASSISTANT_DAILY_MESSAGE_LIMIT,
  });
});

/** Landing-site help widget: rules and published articles only (no model, nothing stored). */
assistantRouter.post('/public/ask', requireAssistantEnabled('assistant'), publicLimiter, async (req, res) => {
  const { text } = parse(z.object({ text: z.string().trim().min(1).max(500) }).strict(), req.body);
  res.json(await answerPublic(text));
});

// ─── Always available to a signed-in user ────────────────────────────────────

assistantRouter.get('/consent', ...user, async (req, res) => res.json(await getConsents(currentUser(req).userId)));
assistantRouter.put('/consent', ...user, async (req, res) =>
  res.json(await updateConsents(currentUser(req).userId, parse(updateConsentSchema, req.body))),
);
assistantRouter.delete('/data', ...user, async (req, res) => res.json(await service.deleteUserData(currentUser(req).userId)));

// ─── Chat ────────────────────────────────────────────────────────────────────

assistantRouter.get('/conversation', ...user, requireApp, async (req, res) => {
  const { app } = parse(appQuery, req.query);
  res.json(await service.currentConversation(currentUser(req).userId, app));
});

assistantRouter.get('/conversations/:id', ...user, async (req, res) => {
  const { userId } = currentUser(req);
  const conversation = await service.ownConversation(userId, String(req.params.id));
  if (assistantKillSwitchOn() || !(await appEnabled(conversation.app))) throw assistantDisabled();
  res.json(await service.conversationWithMessages(userId, conversation.id));
});

const sendSchema = z
  .object({
    app: appSchema.default('instant_doctor'),
    conversationId: z.string().min(1).max(36).optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict();

assistantRouter.post('/messages', ...user, perUser(20), requireApp, async (req, res) => {
  const input = parse(sendSchema, req.body);
  const { userId } = currentUser(req);
  // Mama Cares only: the admin may put the assistant in Mama Cares Plus.
  if (input.app === 'mama_cares') await requireFeature(userId, 'assistant');
  if (input.conversationId) typing.userSent(input.conversationId);
  const result = await respond(userId, input.app, input.text, input.conversationId, zoneOf(res));
  // A conversation started by this message gets the zone too.
  if (zoneOf(res)) await rememberTimeZone(userId, zoneOf(res)!);
  res.status(201).json(result);
});

assistantRouter.post('/conversations/:id/handoff', ...user, async (req, res) => {
  const { userId } = currentUser(req);
  const conversation = await service.ownConversation(userId, String(req.params.id));
  if (assistantKillSwitchOn() || !(await appEnabled(conversation.app))) throw assistantDisabled();
  const { note } = parse(z.object({ note: z.string().trim().max(500).optional() }).strict(), req.body ?? {});
  const { created } = await service.requestHandoff(conversation, 'user_request', note);
  // Asked once: the "Talk to a person" buttons in this chat have done their job.
  await service.retireActions(conversation.id, ['handoff']);
  const message = created ? await service.addMessage({ conversationId: conversation.id, role: 'assistant', kind: 'handoff', body: HANDOFF_TEXT }) : null;
  res.status(created ? 201 : 200).json({ handedOff: true, message: message ? service.serializeMessage(message) : null });
});

/** She is typing (sent every few seconds while she types; `typing: false` when she stops). */
assistantRouter.post('/conversations/:id/typing', ...user, async (req, res) => {
  const conversation = await service.ownConversation(currentUser(req).userId, String(req.params.id));
  if (assistantKillSwitchOn() || !(await appEnabled(conversation.app))) throw assistantDisabled();
  typing.setUserTyping(conversation.id, parse(typing.typingSchema, req.body ?? {}).typing);
  res.status(204).end();
});

/**
 * This device's push token, for apps that keep their own (Mama Cares). Works
 * whatever is switched on, so pushes start as soon as the assistant is on.
 */
assistantRouter.put('/push-token', ...user, async (req, res) => {
  res.json(await push.registerPushToken(currentUser(req).userId, parse(push.registerPushTokenSchema, req.body)));
});
assistantRouter.delete('/push-token', ...user, async (req, res) => {
  res.json(await push.removePushToken(currentUser(req).userId, parse(push.removePushTokenSchema, req.body).token));
});

assistantRouter.get('/unread', ...user, requireApp, async (req, res) => {
  const { app } = parse(appQuery, req.query);
  res.json({ unread: await service.unreadCount(currentUser(req).userId, app) });
});

/** The in-app greeting for users who have not booked, within the outreach rules. */
assistantRouter.get('/greeting', ...user, requireApp, async (req, res) => {
  const { app } = parse(appQuery, req.query);
  const { userId } = currentUser(req);
  const conversationId =
    app === 'mama_cares'
      ? await mamaCaresCheckIn(userId, new Date(), zoneOf(res))
      : await inAppGreeting(userId, app as AssistantApp, new Date(), zoneOf(res));
  res.json(conversationId ? { greeting: true, ...(await service.conversationWithMessages(userId, conversationId)) } : { greeting: false });
});

// ─── Feedback and survey ─────────────────────────────────────────────────────

const promptQuery = z.object({ app: appSchema.default('instant_doctor'), source: z.enum(FEEDBACK_SOURCES).default('survey') });
/** Survey ("why didn't you use the app") is for users who joined at least two days ago and haven't booked. */
const SURVEY_MIN_ACCOUNT_AGE_MS = 2 * 24 * 3_600_000;

assistantRouter.get('/feedback/prompt', ...user, requireApp, async (req, res) => {
  const { app, source } = parse(promptQuery, req.query);
  const { userId } = currentUser(req);
  let show = await service.feedbackPromptDue(userId, app, source);
  if (show && source === 'survey') {
    const [state, account] = await Promise.all([outreachState(userId), getMyAccountStatus(userId)]);
    const joined = 'memberSince' in account && account.memberSince ? account.memberSince.getTime() : Date.now();
    show = !state.hasBooked && Date.now() - joined >= SURVEY_MIN_ACCOUNT_AGE_MS;
  }
  res.json({ show, source });
});

assistantRouter.post('/feedback', ...user, requireApp, async (req, res) => {
  res.status(201).json(await service.submitFeedback(currentUser(req).userId, parse(service.feedbackSchema, req.body)));
});

assistantRouter.post('/feedback/dismiss', ...user, requireApp, async (req, res) => {
  res.json(await service.dismissFeedback(currentUser(req).userId, parse(service.dismissFeedbackSchema, req.body)));
});

// ─── Offers ──────────────────────────────────────────────────────────────────

assistantRouter.get('/offer', ...user, requireApp, async (req, res) => {
  const { app } = parse(appQuery, req.query);
  res.json({ offer: await currentOffer(currentUser(req).userId, app) });
});

assistantRouter.post('/offers/:key/respond', ...user, requireApp, async (req, res) => {
  const body = parse(z.object({ app: appSchema.default('instant_doctor'), event: z.enum(['accepted', 'declined']) }).strict(), req.body);
  res.json(await respondToOffer(currentUser(req).userId, body.app, String(req.params.key), body.event));
});

// ─── Onboarding and navigation ───────────────────────────────────────────────

assistantRouter.get('/onboarding', ...user, requireApp, async (req, res) => {
  const { app } = parse(appQuery, req.query);
  res.json({ app, steps: app === 'mama_cares' ? MAMA_CARES_ONBOARDING : [] });
});

assistantRouter.get('/navigation', ...user, requireApp, async (req, res) => {
  const { app, topic } = parse(appQuery.extend({ topic: z.string().trim().min(1).max(100) }), req.query);
  res.json({ topic: navigationFor(app, topic) });
});

// ═══ Admin (/admin/assistant) ════════════════════════════════════════════════

export const adminAssistantRouter = Router();
adminAssistantRouter.use(requireAssistantEnabled(), authenticateAdmin);

adminAssistantRouter.get('/flags', async (_req, res) => res.json(await getAssistantFlags()));
adminAssistantRouter.put('/flags', async (req, res) => res.json(await setAssistantFlags(parse(updateAssistantFlagsSchema, req.body))));

adminAssistantRouter.get('/conversations', async (req, res) => res.json(await admin.listConversations(parse(admin.conversationsQuery, req.query))));
adminAssistantRouter.get('/conversations/:id', async (req, res) => res.json(await admin.getConversation(String(req.params.id))));
adminAssistantRouter.get('/conversations/:id/live', async (req, res) => res.json(await typing.liveState(String(req.params.id))));
adminAssistantRouter.post('/conversations/:id/typing', async (req, res) =>
  res.json(await typing.staffTyping(String(req.params.id), parse(typing.typingSchema, req.body ?? {}).typing)),
);
adminAssistantRouter.post('/conversations/:id/take-over', async (req, res) =>
  res.json(await admin.takeOver(currentAdmin(req).adminId, String(req.params.id))),
);
adminAssistantRouter.post('/conversations/:id/release', async (req, res) => res.json(await admin.release(String(req.params.id))));
adminAssistantRouter.post('/conversations/:id/messages', async (req, res) =>
  res.status(201).json(await admin.staffReply(currentAdmin(req).adminId, String(req.params.id), parse(admin.staffReplySchema, req.body).body)),
);
adminAssistantRouter.post('/handoffs/:id/assign', async (req, res) =>
  res.json(await admin.assignHandoff(currentAdmin(req).adminId, String(req.params.id), parse(admin.assignSchema, req.body ?? {}).adminId)),
);
adminAssistantRouter.post('/handoffs/:id/resolve', async (req, res) => res.json(await admin.resolveHandoff(String(req.params.id))));

adminAssistantRouter.get('/feedback', async (req, res) => res.json(await admin.listFeedback(parse(admin.feedbackQuery, req.query))));
adminAssistantRouter.get('/feedback/summary', async (req, res) => res.json(await admin.feedbackSummary(parse(admin.feedbackQuery, req.query))));
adminAssistantRouter.get('/feedback/export', async (req, res) => {
  const csv = await admin.exportFeedbackCsv(parse(admin.feedbackQuery, req.query));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="assistant-feedback-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

adminAssistantRouter.get('/dashboard', async (req, res) => res.json(await admin.dashboard(parse(admin.dashboardQuery, req.query).days)));

// ─── Test tools (ASSISTANT_TEST_TOOLS=true, never on live) ────────────────────────────────────────

/** Sends one proactive message (check-in, greeting or offer) to one account now, to try it in the app. */
adminAssistantRouter.post('/test/send', async (req, res) => res.status(201).json(await testtools.sendTest(parse(testtools.testSendSchema, req.body))));

/** The first test tool, kept for existing callers: the Mama Cares check-in. */
const testCheckInSchema = z.object({ email: z.string().trim().toLowerCase().email().max(255) }).strict();
adminAssistantRouter.post('/test/check-in', async (req, res) => {
  const { email } = parse(testCheckInSchema, req.body);
  const result = await testtools.sendTest({ email, kind: 'mama_cares_check_in' });
  res.status(201).json(result);
});

adminAssistantRouter.get('/articles', async (req, res) => res.json(await kb.listArticles(parse(kb.listArticlesQuery, req.query))));
adminAssistantRouter.post('/articles', async (req, res) =>
  res.status(201).json(await kb.createArticle(currentAdmin(req).adminId, parse(kb.articleInputSchema, req.body))),
);
adminAssistantRouter.patch('/articles/:id', async (req, res) =>
  res.json(await kb.updateArticle(currentAdmin(req).adminId, String(req.params.id), parse(kb.articleUpdateSchema, req.body))),
);
adminAssistantRouter.post('/articles/:id/publish', async (req, res) =>
  res.json(await kb.publishArticle(currentAdmin(req).adminId, String(req.params.id), parse(kb.publishSchema, req.body).reviewerName)),
);
adminAssistantRouter.post('/articles/:id/unpublish', async (req, res) =>
  res.json(await kb.unpublishArticle(currentAdmin(req).adminId, String(req.params.id))),
);
