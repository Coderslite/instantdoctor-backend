/**
 * Loads the product help articles (src/modules/assistant/assistant.articles.ts)
 * into the assistant knowledge base. Safe to run again: it adds missing
 * articles and leaves existing ones alone.
 *
 *   tsx --env-file=.env scripts/seed-assistant-articles.ts [options]
 *
 *   --overwrite            Also replace articles whose text differs from the
 *                          file. Each becomes a new version, back in draft.
 *   --publish "Full Name"  Publish every seeded draft, naming the person who
 *                          reviewed them. Without it everything stays draft,
 *                          to be reviewed and published in the admin.
 *   --confirm-live         Required to write to the live database. Even then,
 *                          prefer leaving articles as drafts for review.
 *
 * Every article goes through the same checks as the admin (no health advice),
 * and is saved as the first admin account unless --admin <id> is given.
 */
import { asc, eq } from 'drizzle-orm';
import { closeDatabase, databaseConfig, databaseLabel, db } from '../src/db/client.js';
import { admins, assistantKnowledgeArticles } from '../src/db/schema/index.js';
import { PRODUCT_ARTICLES } from '../src/modules/assistant/assistant.articles.js';
import { createArticle, publishArticle, updateArticle } from '../src/modules/assistant/assistant.knowledge.js';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const overwrite = flag('--overwrite');
const reviewer = value('--publish');
if (flag('--publish') && (!reviewer || reviewer.trim().length < 2)) throw new Error('--publish needs the reviewer\'s name, e.g. --publish "Ada Obi"');

const same = (a: string[] | null, b: string[]) => JSON.stringify(a ?? []) === JSON.stringify(b);

try {
  console.log(`Database: ${databaseLabel}`);
  if (databaseConfig.target === 'live' && !flag('--confirm-live')) throw new Error('This is the live database. Add --confirm-live if the owner has approved it.');

  const adminId =
    value('--admin') ?? (await db.select({ id: admins.id }).from(admins).orderBy(asc(admins.createdAt)).limit(1))[0]?.id;
  if (!adminId) throw new Error('No admin account found. Create one first, or pass --admin <id>.');

  const counts = { created: 0, updated: 0, unchanged: 0, differs: 0, published: 0 };
  for (const a of PRODUCT_ARTICLES) {
    const [row] = await db.select().from(assistantKnowledgeArticles).where(eq(assistantKnowledgeArticles.slug, a.slug));
    let id = row?.id;
    if (!row) {
      id = (await createArticle(adminId, a)).id;
      counts.created++;
    } else if (row.title === a.title && row.body === a.body && row.scope === a.scope && same(row.keywords, a.keywords)) {
      counts.unchanged++;
    } else if (overwrite) {
      await updateArticle(adminId, row.id, { title: a.title, body: a.body, scope: a.scope, keywords: a.keywords });
      counts.updated++;
    } else {
      console.log(`  differs (kept as is; --overwrite to replace): ${a.slug}`);
      counts.differs++;
      continue;
    }
    if (reviewer) {
      const [now] = await db.select({ status: assistantKnowledgeArticles.status }).from(assistantKnowledgeArticles).where(eq(assistantKnowledgeArticles.id, id!));
      if (now?.status === 'draft') {
        await publishArticle(adminId, id!, reviewer.trim());
        counts.published++;
      }
    }
  }
  console.log(
    `${PRODUCT_ARTICLES.length} articles: ${counts.created} added, ${counts.updated} replaced, ${counts.unchanged} unchanged, ${counts.differs} differ, ${counts.published} published.`,
  );
  if (!reviewer && counts.created + counts.updated > 0) console.log('All new articles are drafts. Review and publish them in the admin (Assistant, then Articles).');
} finally {
  await closeDatabase();
}
