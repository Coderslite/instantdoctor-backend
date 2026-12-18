import { and, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import {
  assistantKnowledgeArticles,
  KNOWLEDGE_SCOPES,
  type AssistantApp,
  type AssistantCitation,
  type KnowledgeScope,
} from '../../db/schema/index.js';
import { conflict, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { normalize, outputNeedsRefusal } from './assistant.rules.js';

/**
 * App help articles. Only published articles are ever shown, and publishing
 * needs a named product reviewer. Editing an article makes a new version and
 * takes it back to draft until it is reviewed again.
 */

type Article = typeof assistantKnowledgeArticles.$inferSelect;

export const scopesFor = (app: AssistantApp): KnowledgeScope[] =>
  app === 'mama_cares' ? ['mama_cares', 'all'] : ['instant_doctor', 'all'];

const CACHE_MS = isTest ? 0 : 60_000;
let cache: { rows: Article[]; at: number } | null = null;
export const clearKnowledgeCache = () => (cache = null);

/**
 * Changes whenever the published articles change (added, edited, published,
 * unpublished), so answers remembered before that can be dropped.
 */
let stamp = '';
export const knowledgeStamp = () => stamp;

async function published(): Promise<Article[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = await db.select().from(assistantKnowledgeArticles).where(eq(assistantKnowledgeArticles.status, 'published'));
  cache = { rows, at: Date.now() };
  stamp = rows
    .map((r) => `${r.id}:${r.version}:${r.publishedAt?.getTime() ?? 0}`)
    .sort()
    .join('|');
  return rows;
}

const STOP = new Set(
  'a an the i my me you your is are was do does did how what where when why can could should would to of in on for with and or it this that be have has not no please hi hello app'.split(' '),
);
const words = (text: string) =>
  normalize(text)
    .replace(/[^a-z0-9' ]/g, ' ')
    .split(' ')
    .filter((w) => !STOP.has(w))
    .map((w) => w.replace(/'s$/, '').replace(/s$/, ''))
    .filter((w) => w.length > 1 && !STOP.has(w));

/** Simple keyword overlap score; good enough for a few dozen help articles. */
function score(article: Article, query: string[]): number {
  if (query.length === 0) return 0;
  const title = new Set(words(article.title));
  const keys = new Set((article.keywords ?? []).flatMap(words));
  const body = new Set(words(article.body));
  let s = 0;
  for (const w of query) s += (title.has(w) ? 3 : 0) + (keys.has(w) ? 3 : 0) + (body.has(w) ? 1 : 0);
  return s / query.length;
}

export interface KnowledgeHit {
  article: Article;
  score: number;
}

/** Published articles for this app, best match first. */
export async function searchKnowledge(app: AssistantApp, query: string, limit = 3): Promise<KnowledgeHit[]> {
  const scopes = scopesFor(app);
  const q = words(query);
  return (await published())
    .filter((a) => scopes.includes(a.scope))
    .map((article) => ({ article, score: score(article, q) }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Score above which an article answers the question on its own (no model call). */
export const DIRECT_ANSWER_SCORE = 2.5;

export const citationOf = (a: Article): AssistantCitation => ({ articleId: a.id, slug: a.slug, title: a.title, version: a.version });

/** Most useful articles to show when nothing else matched (the FAQ). */
export async function faq(app: AssistantApp, limit = 4): Promise<Article[]> {
  const scopes = scopesFor(app);
  return (await published())
    .filter((a) => scopes.includes(a.scope))
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, limit);
}

// ─── Admin ───────────────────────────────────────────────────────────────────

const slug = z
  .string()
  .min(2)
  .max(120)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower-case words joined by hyphens');

export const articleInputSchema = z
  .object({
    slug,
    scope: z.enum(KNOWLEDGE_SCOPES).default('all'),
    title: z.string().trim().min(3).max(200),
    body: z.string().trim().min(10).max(5000),
    keywords: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  })
  .strict();
export const articleUpdateSchema = articleInputSchema.partial().strict();
export const publishSchema = z.object({ reviewerName: z.string().trim().min(2).max(120) }).strict();
export const listArticlesQuery = z.object({
  status: z.enum(['draft', 'published', 'unpublished']).optional(),
  scope: z.enum(KNOWLEDGE_SCOPES).optional(),
  q: z.string().trim().max(100).optional(),
});

export const serializeArticle = (a: Article) => ({
  id: a.id,
  slug: a.slug,
  scope: a.scope,
  title: a.title,
  body: a.body,
  keywords: a.keywords ?? [],
  version: a.version,
  status: a.status,
  reviewerName: a.reviewerName,
  reviewedAt: a.reviewedAt,
  publishedAt: a.publishedAt,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

/** Help articles must never carry clinical advice. */
function assertNoClinicalContent(title: string, body: string) {
  if (outputNeedsRefusal(`${title}. ${body}`))
    throw unprocessable('CLINICAL_CONTENT', 'Help articles are for using the app only. Remove the health advice and try again.');
}

export async function listArticles(query: z.infer<typeof listArticlesQuery>) {
  const conditions = [];
  if (query.status) conditions.push(eq(assistantKnowledgeArticles.status, query.status));
  if (query.scope) conditions.push(eq(assistantKnowledgeArticles.scope, query.scope));
  if (query.q)
    conditions.push(
      or(like(assistantKnowledgeArticles.title, `%${query.q}%`), like(assistantKnowledgeArticles.body, `%${query.q}%`)),
    );
  const rows = await db
    .select()
    .from(assistantKnowledgeArticles)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(assistantKnowledgeArticles.updatedAt));
  return { items: rows.map(serializeArticle) };
}

async function find(id: string) {
  const [row] = await db.select().from(assistantKnowledgeArticles).where(eq(assistantKnowledgeArticles.id, id));
  if (!row) throw notFound('Article');
  return row;
}

export async function createArticle(adminId: string, input: z.infer<typeof articleInputSchema>) {
  assertNoClinicalContent(input.title, input.body);
  const [taken] = await db
    .select({ id: assistantKnowledgeArticles.id })
    .from(assistantKnowledgeArticles)
    .where(eq(assistantKnowledgeArticles.slug, input.slug));
  if (taken) throw conflict('SLUG_TAKEN', 'An article with this slug already exists');
  const id = newId();
  await db.insert(assistantKnowledgeArticles).values({ id, ...input, status: 'draft', updatedByAdminId: adminId });
  clearKnowledgeCache();
  return serializeArticle(await find(id));
}

/** Any change makes a new version and takes it back to draft for review. */
export async function updateArticle(adminId: string, id: string, input: z.infer<typeof articleUpdateSchema>) {
  const current = await find(id);
  assertNoClinicalContent(input.title ?? current.title, input.body ?? current.body);
  if (input.slug && input.slug !== current.slug) {
    const [taken] = await db
      .select({ id: assistantKnowledgeArticles.id })
      .from(assistantKnowledgeArticles)
      .where(eq(assistantKnowledgeArticles.slug, input.slug));
    if (taken) throw conflict('SLUG_TAKEN', 'An article with this slug already exists');
  }
  await db
    .update(assistantKnowledgeArticles)
    .set({
      ...input,
      version: sql`${assistantKnowledgeArticles.version} + 1`,
      status: 'draft',
      reviewerName: null,
      reviewedAt: null,
      publishedAt: null,
      updatedByAdminId: adminId,
    })
    .where(eq(assistantKnowledgeArticles.id, id));
  clearKnowledgeCache();
  return serializeArticle(await find(id));
}

export async function publishArticle(adminId: string, id: string, reviewerName: string) {
  const current = await find(id);
  assertNoClinicalContent(current.title, current.body);
  const now = new Date();
  await db
    .update(assistantKnowledgeArticles)
    .set({ status: 'published', reviewerName, reviewedAt: now, publishedAt: now, updatedByAdminId: adminId })
    .where(eq(assistantKnowledgeArticles.id, id));
  clearKnowledgeCache();
  return serializeArticle(await find(id));
}

export async function unpublishArticle(adminId: string, id: string) {
  await find(id);
  await db
    .update(assistantKnowledgeArticles)
    .set({ status: 'unpublished', updatedByAdminId: adminId })
    .where(eq(assistantKnowledgeArticles.id, id));
  clearKnowledgeCache();
  return serializeArticle(await find(id));
}

export async function articlesByIds(ids: string[]) {
  if (ids.length === 0) return [];
  return db.select().from(assistantKnowledgeArticles).where(inArray(assistantKnowledgeArticles.id, ids));
}
