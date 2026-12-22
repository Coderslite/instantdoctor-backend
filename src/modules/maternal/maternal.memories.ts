import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { db } from '../../db/client.js';
import { maternalMemories, maternalPregnancies } from '../../db/schema/index.js';
import { notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { fileUrlsById, ownedReadyFiles, removeFiles } from '../files/files.service.js';
import type { memoriesQuery, memorySchema, memoryUpdateSchema } from './maternal.schemas.js';
import { gestationOn, lmpOf } from './maternal.service.js';

/**
 * Her private memory book. Only she can read or change her memories: every
 * query is by her own user id, and her doctor has no route to them.
 */

type Memory = typeof maternalMemories.$inferSelect;
const today = () => new Date().toISOString().slice(0, 10);

/** Her pregnancy that the day falls in, and the week she was in on it (null after the birth or before it began). */
async function weekOn(userId: string, day: string) {
  const rows = await db
    .select()
    .from(maternalPregnancies)
    .where(eq(maternalPregnancies.userId, userId))
    .orderBy(desc(maternalPregnancies.createdAt))
    .limit(5);
  for (const p of rows) {
    if (!p.lmpDate && !p.dueDate) continue;
    // Before this pregnancy began: maybe an earlier one.
    if (day < lmpOf(p)) continue;
    if (p.deliveryDate && day > p.deliveryDate) return { pregnancyId: p.id, week: null };
    const { weeks } = gestationOn(p, day);
    return { pregnancyId: p.id, week: weeks <= 42 ? weeks : null };
  }
  return { pregnancyId: rows[0]?.id ?? null, week: null };
}

async function serialize(rows: Memory[]) {
  const urls = await fileUrlsById(rows.flatMap((m) => m.photoFileIds));
  return rows.map((m) => ({
    id: m.id,
    about: m.about,
    title: m.title,
    note: m.note,
    week: m.week,
    happenedOn: m.happenedOn,
    isFavourite: m.isFavourite,
    photos: m.photoFileIds.flatMap((id) => {
      const url = urls.get(id);
      return url ? [{ id, url }] : [];
    }),
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  }));
}

async function own(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(maternalMemories)
    .where(and(eq(maternalMemories.id, id), eq(maternalMemories.userId, userId)));
  if (!row) throw notFound('Memory');
  return row;
}

const notFuture = (day: string) => {
  if (day > today()) throw unprocessable('FUTURE_DATE', "A memory can't be dated in the future");
};

/** Newest first. */
export async function listMemories(userId: string, q: z.infer<typeof memoriesQuery>) {
  const filters: SQL[] = [eq(maternalMemories.userId, userId)];
  if (q.about) filters.push(eq(maternalMemories.about, q.about));
  if (q.favourites) filters.push(eq(maternalMemories.isFavourite, true));
  const rows = await db
    .select()
    .from(maternalMemories)
    .where(and(...filters))
    .orderBy(desc(maternalMemories.happenedOn), desc(maternalMemories.createdAt))
    .limit(q.limit + 1)
    .offset(q.offset);
  const more = rows.length > q.limit;
  return {
    items: await serialize(rows.slice(0, q.limit)),
    limit: q.limit,
    offset: q.offset,
    nextOffset: more ? q.offset + q.limit : null,
  };
}

export async function getMemory(userId: string, id: string) {
  return (await serialize([await own(userId, id)]))[0]!;
}

export async function createMemory(userId: string, input: z.infer<typeof memorySchema>) {
  const day = input.happenedOn ?? today();
  notFuture(day);
  await ownedReadyFiles(userId, input.photoFileIds, 'memory_photo');
  await assertUnused(userId, input.photoFileIds);
  const { pregnancyId, week } = await weekOn(userId, day);
  const id = newId();
  await db.insert(maternalMemories).values({
    id,
    userId,
    pregnancyId,
    about: input.about,
    title: input.title,
    note: input.note ?? null,
    week,
    happenedOn: day,
    photoFileIds: input.photoFileIds,
    isFavourite: input.isFavourite,
  });
  return getMemory(userId, id);
}

export async function updateMemory(userId: string, id: string, input: z.infer<typeof memoryUpdateSchema>) {
  const before = await own(userId, id);
  const patch: Partial<typeof maternalMemories.$inferInsert> = {};
  if (input.about) patch.about = input.about;
  if (input.title !== undefined) patch.title = input.title;
  if (input.note !== undefined) patch.note = input.note;
  if (input.isFavourite !== undefined) patch.isFavourite = input.isFavourite;
  if (input.happenedOn && input.happenedOn !== before.happenedOn) {
    notFuture(input.happenedOn);
    Object.assign(patch, { happenedOn: input.happenedOn, ...(await weekOn(userId, input.happenedOn)) });
  }
  let removed: string[] = [];
  if (input.photoFileIds) {
    const added = input.photoFileIds.filter((f) => !before.photoFileIds.includes(f));
    await ownedReadyFiles(userId, input.photoFileIds, 'memory_photo');
    await assertUnused(userId, added, id);
    patch.photoFileIds = input.photoFileIds;
    removed = before.photoFileIds.filter((f) => !input.photoFileIds!.includes(f));
  }
  await db.update(maternalMemories).set(patch).where(and(eq(maternalMemories.id, id), eq(maternalMemories.userId, userId)));
  await removeFiles(removed);
  return getMemory(userId, id);
}

/** Deletes the memory and its photos for good. */
export async function deleteMemory(userId: string, id: string) {
  const row = await own(userId, id);
  await db.delete(maternalMemories).where(and(eq(maternalMemories.id, id), eq(maternalMemories.userId, userId)));
  await removeFiles(row.photoFileIds);
}

/** A photo belongs to one memory. */
async function assertUnused(userId: string, fileIds: string[], except?: string) {
  if (!fileIds.length) return;
  const rows = await db
    .select({ id: maternalMemories.id, photoFileIds: maternalMemories.photoFileIds })
    .from(maternalMemories)
    .where(eq(maternalMemories.userId, userId));
  const used = rows.some((m) => m.id !== except && m.photoFileIds.some((f) => fileIds.includes(f)));
  if (used) throw unprocessable('PHOTO_USED', 'That photo is already in another memory');
}
