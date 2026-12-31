import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { isTest } from '../../config/env.js';
import { paginationQuery } from '../../lib/pagination.js';
import { parse } from '../../lib/validation.js';
import { authenticateAdmin, currentAdmin } from '../../middleware/authenticate-admin.js';
import { authenticate, currentUser, requireRole } from '../../middleware/authenticate.js';
import * as access from './community.access.js';
import * as admin from './community.admin.js';
import { attachFile } from '../files/files.service.js';
import { actorFor, assertLead, listAudit, type Actor } from './community.audit.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { getCommunityFlags, postingClosedBy, requireCommunity, updateCommunityFlagsSchema } from './community.flags.js';
import * as groups from './community.groups.js';
import * as media from './community.media.js';
import * as moderation from './community.moderation.js';
import { listNotices, markNoticesRead } from './community.notify.js';
import { confirmPhone, startPhoneCheck } from './community.phone.js';
import * as posts from './community.posts.js';
import { report } from './community.reports.js';
import * as s from './community.schemas.js';
import { planFeatureGate } from '../maternal/maternal.plan.js';
import * as sessions from './community.sessions.js';

/**
 * The Mama Cares community, mounted at /community and /admin/community: new
 * prefixes, so no existing route changes. Everything but /config and /policy
 * answers 404 while the `community` switch is off. There is no endpoint for
 * messages between members.
 */
export const communityRouter = Router();

const perUser = (limit: number) =>
  rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => isTest,
    keyGenerator: (req) => req.auth?.userId ?? 'anonymous',
  });

const on = requireCommunity();
const member = [authenticate, requireRole('user'), on, perUser(240)];
/** Posting, replying and reacting: free unless the admin put the community in Mama Cares Plus. */
const paid = planFeatureGate('community');
const memberSessions = [authenticate, requireRole('user'), requireCommunity('community_doctor_sessions'), perUser(240)];
const doctor = [authenticate, requireRole('doctor'), requireCommunity('community_doctor_sessions')];
const me = (req: Request) => currentUser(req).userId;
const idOf = (req: Request) => String(req.params.id);

// ─── Public ──────────────────────────────────────────────────────────────────

/** Always answers. Says nothing more than "off" while the community is off. */
communityRouter.get('/config', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const flags = await getCommunityFlags();
  if (!flags.community) {
    res.json({ community: false });
    return;
  }
  const C = COMMUNITY_CONFIG;
  res.json({
    community: true,
    postingOpen: (await postingClosedBy(flags)) === null,
    doctorSessions: flags.community_doctor_sessions,
    photos: flags.community_photos,
    reactions: flags.community_reactions ? C.emojis : [],
    sharing: flags.community_sharing,
    milestoneMoments: C.milestoneMoments.map(({ key, emoji, title }) => ({ key, emoji, title })),
    photoLimits: C.photos,
    waitingPeriodHours: C.waitingPeriodHours,
    editWindowMinutes: C.editWindowMinutes,
    maxReplyDepth: C.maxReplyDepth,
    limits: C.limits,
    pollTopics: C.pollTopics,
    poll: C.poll,
    rules: C.rules,
    retentionDays: C.retentionDays,
  });
});

communityRouter.get('/policy', async (_req, res) => res.json({ ...COMMUNITY_CONFIG.policy, retentionDays: COMMUNITY_CONFIG.retentionDays }));

// ─── Me ──────────────────────────────────────────────────────────────────────

communityRouter.get('/me', ...member, async (req, res) => res.json(await access.myState(me(req))));
communityRouter.put('/me', ...member, async (req, res) => {
  await access.setDisplayName(me(req), parse(s.displayNameSchema, req.body).displayName);
  res.json(await access.myState(me(req)));
});
communityRouter.get('/me/posts', ...member, async (req, res) => res.json(await posts.myPosts(me(req), parse(paginationQuery, req.query))));
communityRouter.get('/me/saved', ...member, async (req, res) => res.json(await posts.savedPosts(me(req), parse(paginationQuery, req.query))));
communityRouter.post('/rules/accept', ...member, async (req, res) => {
  const input = parse(s.acceptRulesSchema, req.body);
  await access.acceptRules(me(req), input.version, input.displayName);
  res.json(await access.myState(me(req)));
});
communityRouter.post('/phone/start', ...member, perUser(5), async (req, res) => res.json(await startPhoneCheck(me(req), parse(s.phoneStartSchema, req.body).phone)));
communityRouter.post('/phone/confirm', ...member, perUser(10), async (req, res) => res.json(await confirmPhone(me(req), parse(s.phoneConfirmSchema, req.body).code)));
communityRouter.post('/appeals', ...member, async (req, res) => {
  res.status(201).json(await access.appeal(me(req), parse(s.appealSchema, req.body).body));
});
communityRouter.get('/notices', ...member, async (req, res) => res.json(await listNotices(me(req), parse(paginationQuery, req.query))));
communityRouter.post('/notices/read', ...member, async (req, res) => {
  await markNoticesRead(me(req));
  res.status(204).end();
});
/** The same emergency check as posting, for the message she sees before she posts. Nothing is stored. */
communityRouter.post('/check', ...member, async (req, res) => res.json(await posts.checkDraft(me(req), parse(s.checkSchema, req.body).text)));

// ─── Groups and feeds ────────────────────────────────────────────────────────

communityRouter.get('/groups', ...member, async (req, res) => res.json(await groups.listGroups(me(req))));
communityRouter.get('/groups/:id', ...member, async (req, res) => res.json(await groups.getGroup(me(req), idOf(req))));
communityRouter.post('/groups/:id/join', ...member, async (req, res) => res.json(await groups.joinGroup(me(req), idOf(req))));
communityRouter.post('/groups/:id/leave', ...member, async (req, res) => {
  await groups.leaveGroup(me(req), idOf(req));
  res.status(204).end();
});
communityRouter.put('/groups/:id/mute', ...member, async (req, res) => res.json(await groups.muteGroup(me(req), idOf(req), parse(s.muteSchema, req.body).muted)));
communityRouter.get('/feed', ...member, async (req, res) => {
  const { sort, from, after, ...pagination } = parse(s.feedQuery, req.query);
  res.json(await posts.myFeed(me(req), sort, pagination, { from, after }));
});
communityRouter.get('/groups/:id/posts', ...member, async (req, res) => {
  const { sort, q, from, after, ...pagination } = parse(s.groupFeedQuery, req.query);
  res.json(await posts.groupFeed(me(req), idOf(req), sort, pagination, q, { from, after }));
});

// ─── Posts ───────────────────────────────────────────────────────────────────

communityRouter.post('/groups/:id/posts', ...member, paid, async (req, res) => {
  res.status(201).json(await posts.createPost(me(req), idOf(req), parse(s.postSchema, req.body)));
});
communityRouter.post('/groups/:id/polls', ...member, paid, async (req, res) => {
  res.status(201).json(await posts.createPoll(me(req), idOf(req), parse(s.pollSchema, req.body)));
});
communityRouter.post('/groups/:id/milestones', ...member, paid, async (req, res) => {
  const { note, images, moment } = parse(s.milestoneSchema, req.body ?? {});
  res.status(201).json(await posts.shareMilestone(me(req), idOf(req), note, images, moment));
});
communityRouter.get('/posts/:id', ...member, async (req, res) => res.json(await posts.getPost(me(req), idOf(req))));
communityRouter.patch('/posts/:id', ...member, async (req, res) => res.json(await posts.editPost(me(req), idOf(req), parse(s.editPostSchema, req.body))));
communityRouter.delete('/posts/:id', ...member, async (req, res) => {
  await posts.deletePost(me(req), idOf(req));
  res.status(204).end();
});
communityRouter.put('/posts/:id/vote', ...member, async (req, res) => res.json(await posts.vote(me(req), 'post', idOf(req), parse(s.voteSchema, req.body).value)));
communityRouter.put('/posts/:id/me-too', ...member, async (req, res) => res.json(await posts.setMeToo(me(req), idOf(req), parse(s.meTooSchema, req.body).on)));
communityRouter.post('/posts/:id/reshare', ...member, paid, async (req, res) => {
  const { groupId, body } = parse(s.reshareSchema, req.body);
  res.status(201).json(await posts.resharePost(me(req), idOf(req), { groupId, body }));
});
communityRouter.put('/posts/:id/save', ...member, async (req, res) => res.json(await posts.setSaved(me(req), idOf(req), parse(s.saveSchema, req.body).saved)));
communityRouter.post('/posts/:id/poll-vote', ...member, paid, async (req, res) =>
  res.json(await posts.votePoll(me(req), idOf(req), parse(s.pollVoteSchema, req.body).optionId)),
);

// ─── Replies ─────────────────────────────────────────────────────────────────

communityRouter.get('/posts/:id/replies', ...member, async (req, res) => res.json(await posts.listReplies(me(req), idOf(req), parse(s.repliesQuery, req.query))));
communityRouter.post('/posts/:id/replies', ...member, paid, async (req, res) => {
  res.status(201).json(await posts.createReply(me(req), idOf(req), parse(s.replySchema, req.body)));
});
communityRouter.patch('/replies/:id', ...member, async (req, res) => res.json(await posts.editReply(me(req), idOf(req), parse(s.editReplySchema, req.body).body)));
communityRouter.delete('/replies/:id', ...member, async (req, res) => {
  await posts.deleteReply(me(req), idOf(req));
  res.status(204).end();
});
communityRouter.put('/posts/:id/reaction', ...member, paid, async (req, res) =>
  res.json(await media.setReaction(me(req), 'post', idOf(req), parse(s.reactionSchema, req.body).emoji)),
);
communityRouter.put('/replies/:id/reaction', ...member, paid, async (req, res) =>
  res.json(await media.setReaction(me(req), 'reply', idOf(req), parse(s.reactionSchema, req.body).emoji)),
);
communityRouter.put('/replies/:id/vote', ...member, async (req, res) => res.json(await posts.vote(me(req), 'reply', idOf(req), parse(s.voteSchema, req.body).value)));

// ─── Reporting and blocking ──────────────────────────────────────────────────

communityRouter.post('/reports', ...member, async (req, res) => {
  const result = await report(me(req), parse(s.reportSchema, req.body));
  res.status(result.created ? 201 : 200).json({ reported: true });
});
communityRouter.get('/blocks', ...member, async (req, res) => res.json(await access.listBlocks(me(req))));
communityRouter.put('/blocks/:id', ...member, async (req, res) => {
  await access.block(me(req), idOf(req));
  res.status(204).end();
});
communityRouter.delete('/blocks/:id', ...member, async (req, res) => {
  await access.unblock(me(req), idOf(req));
  res.status(204).end();
});

// ─── Doctor Q&A nights ───────────────────────────────────────────────────────

communityRouter.get('/sessions', ...memberSessions, async (req, res) => res.json(await sessions.listSessions(me(req), parse(s.sessionsQuery, req.query).groupId)));
communityRouter.get('/sessions/:id', ...memberSessions, async (req, res) => res.json(await sessions.getSession(me(req), idOf(req))));
communityRouter.post('/sessions/:id/questions', ...memberSessions, paid, async (req, res) => {
  res.status(201).json(await sessions.askQuestion(me(req), idOf(req), parse(s.questionSchema, req.body).body));
});
communityRouter.delete('/questions/:id', ...memberSessions, async (req, res) => {
  await sessions.withdrawQuestion(me(req), idOf(req));
  res.status(204).end();
});

communityRouter.get('/doctor/sessions', ...doctor, async (req, res) => res.json(await sessions.doctorSessions(me(req))));
communityRouter.get('/doctor/sessions/:id', ...doctor, async (req, res) => res.json(await sessions.doctorSession(me(req), idOf(req))));
communityRouter.post('/doctor/sessions/:id/answers', ...doctor, async (req, res) => {
  res.status(201).json(await sessions.answerAsDoctor(me(req), idOf(req), parse(s.answerSchema, req.body)));
});
communityRouter.get('/doctor/escalations', authenticate, requireRole('doctor'), on, async (req, res) => {
  const { status, ...pagination } = parse(s.escalationsQuery, req.query);
  res.json(await moderation.listEscalations({ status, doctorId: me(req) }, pagination));
});
communityRouter.post('/doctor/escalations/:id/close', authenticate, requireRole('doctor'), on, async (req, res) => {
  await moderation.closeEscalation({ doctorId: me(req) }, idOf(req), parse(s.outcomeSchema, req.body).outcome);
  res.status(204).end();
});

// ─── Admin ───────────────────────────────────────────────────────────────────

/**
 * Needs the `community` admin area and a community role on top. Works while
 * the community is off, so groups and the roster can be set up first.
 */
export const adminCommunityRouter = Router();
adminCommunityRouter.use(authenticateAdmin);
adminCommunityRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  const { adminId, role } = currentAdmin(req);
  res.locals.actor = await actorFor(adminId, role);
  next();
});
const actor = (res: Response) => res.locals.actor as Actor;

adminCommunityRouter.get('/overview', async (_req, res) => res.json(await admin.overview(actor(res))));
adminCommunityRouter.put('/flags', async (req, res) => res.json(await admin.updateFlags(actor(res), parse(updateCommunityFlagsSchema, req.body))));

adminCommunityRouter.get('/queue', async (req, res) => {
  const { limit, offset, ...filters } = parse(s.queueQuery, req.query);
  res.json(await moderation.queue(filters, { limit, offset }));
});
adminCommunityRouter.post('/actions', async (req, res) => {
  res.status(201).json(await moderation.act(actor(res), parse(s.actionSchema, req.body)));
});
adminCommunityRouter.get('/actions', async (req, res) => {
  const { limit, offset, ...filters } = parse(s.historyQuery, req.query);
  res.json(await moderation.history(filters, { limit, offset }));
});
adminCommunityRouter.get('/suspensions', async (req, res) => res.json(await moderation.listSuspensions(parse(paginationQuery, req.query))));
adminCommunityRouter.get('/appeals', async (req, res) => {
  const { status, ...pagination } = parse(s.appealsQuery, req.query);
  res.json(await moderation.listAppeals(actor(res), status, pagination));
});
adminCommunityRouter.post('/appeals/:id/decision', async (req, res) => res.json(await moderation.decideAppeal(actor(res), idOf(req), parse(s.appealDecisionSchema, req.body))));
adminCommunityRouter.get('/escalations', async (req, res) => {
  const { status, ...pagination } = parse(s.escalationsQuery, req.query);
  res.json(await moderation.listEscalations({ status }, pagination));
});
adminCommunityRouter.post('/escalations/:id/close', async (req, res) => {
  await moderation.closeEscalation({ actor: actor(res) }, idOf(req), parse(s.outcomeSchema, req.body).outcome);
  res.status(204).end();
});

adminCommunityRouter.get('/groups', async (_req, res) => res.json(await admin.adminGroups()));
adminCommunityRouter.post('/groups', async (req, res) => {
  res.status(201).json(await admin.createGroup(actor(res), parse(s.createGroupSchema, req.body)));
});
adminCommunityRouter.patch('/groups/:id', async (req, res) => {
  await admin.updateGroup(actor(res), idOf(req), parse(s.updateGroupSchema, req.body));
  res.status(204).end();
});
/** A picture for the group: an admin upload (purpose community_group_image), by its file id. Leads only. */
adminCommunityRouter.put('/groups/:id/image', async (req, res) => {
  const { fileId } = parse(s.groupImageSchema, req.body);
  assertLead(actor(res));
  const imageUrl = await attachFile({ kind: 'admin', id: currentAdmin(req).adminId }, fileId, ['community_group_image']);
  res.json(await admin.setGroupImage(actor(res), idOf(req), imageUrl));
});
adminCommunityRouter.delete('/groups/:id/image', async (req, res) => {
  await admin.setGroupImage(actor(res), idOf(req), null);
  res.status(204).end();
});
adminCommunityRouter.put('/groups/:id/moderators', async (req, res) => {
  await admin.setGroupModerators(actor(res), idOf(req), parse(s.groupModeratorsSchema, req.body).adminIds);
  res.status(204).end();
});
adminCommunityRouter.get('/groups/:id/members', async (req, res) => {
  const { status, ...pagination } = parse(s.membersQuery, req.query);
  res.json(await admin.groupMembers(idOf(req), status, pagination));
});
adminCommunityRouter.post('/groups/:id/requests/:userId', async (req, res) => {
  await admin.decideJoinRequest(actor(res), idOf(req), String(req.params.userId), parse(s.joinDecisionSchema, req.body));
  res.status(204).end();
});
adminCommunityRouter.post('/groups/:id/invites', async (req, res) => {
  await admin.inviteToGroup(actor(res), idOf(req), parse(s.inviteSchema, req.body).email);
  res.status(204).end();
});
adminCommunityRouter.get('/groups/:id/posts', async (req, res) => res.json(await admin.groupPosts(idOf(req), parse(paginationQuery, req.query))));
adminCommunityRouter.post('/groups/:id/threads', async (req, res) => {
  res.status(201).json(await admin.createStaffThread(actor(res), idOf(req), parse(s.staffThreadSchema, req.body)));
});
adminCommunityRouter.get('/posts/:id', async (req, res) => res.json(await admin.thread(idOf(req))));
adminCommunityRouter.put('/posts/:id/pin', async (req, res) => res.json(await admin.pinPost(actor(res), idOf(req), parse(s.pinSchema, req.body).pinned)));
adminCommunityRouter.post('/posts/:id/replies', async (req, res) => {
  res.status(201).json(await admin.staffReply(actor(res), idOf(req), parse(s.editReplySchema, req.body).body));
});
adminCommunityRouter.put('/replies/:id/pin', async (req, res) => res.json(await sessions.pinReply(actor(res), idOf(req), parse(s.pinSchema, req.body).pinned)));

adminCommunityRouter.get('/sessions', async (req, res) => res.json(await sessions.adminSessions(parse(paginationQuery, req.query))));
adminCommunityRouter.post('/sessions', async (req, res) => {
  res.status(201).json(await sessions.createSession(actor(res), parse(s.createSessionSchema, req.body)));
});
adminCommunityRouter.get('/sessions/:id', async (req, res) => res.json(await sessions.adminSession(idOf(req))));
adminCommunityRouter.patch('/sessions/:id', async (req, res) => res.json(await sessions.updateSession(actor(res), idOf(req), parse(s.updateSessionSchema, req.body))));
adminCommunityRouter.post('/sessions/:id/answers', async (req, res) => {
  res.status(201).json(await sessions.answerAsStaff(actor(res), idOf(req), parse(s.staffAnswerSchema, req.body)));
});
adminCommunityRouter.post('/questions/:id/decision', async (req, res) => res.json(await sessions.reviewQuestion(actor(res), idOf(req), parse(s.questionDecisionSchema, req.body))));
adminCommunityRouter.get('/doctors', async (_req, res) => res.json(await admin.doctorsToChoose()));

adminCommunityRouter.get('/staff', async (_req, res) => res.json(await admin.listStaff()));
adminCommunityRouter.put('/staff/:id', async (req, res) => {
  const { role, reason } = parse(s.staffRoleSchema, req.body);
  await admin.setStaffRole(actor(res), idOf(req), role, reason);
  res.status(204).end();
});
adminCommunityRouter.get('/roster', async (req, res) => {
  const { from, to } = parse(s.rosterQuery, req.query);
  res.json(await admin.listRoster(from, to));
});
adminCommunityRouter.post('/roster', async (req, res) => {
  res.status(201).json(await admin.addShift(actor(res), parse(s.shiftSchema, req.body)));
});
adminCommunityRouter.delete('/roster/:id', async (req, res) => {
  await admin.removeShift(actor(res), idOf(req));
  res.status(204).end();
});

adminCommunityRouter.get('/audit', async (req, res) => {
  const { limit, offset, ...filters } = parse(s.auditQuery, req.query);
  res.json(await listAudit(filters, { limit, offset }));
});
