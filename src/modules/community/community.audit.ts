import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { db, type Executor } from '../../db/client.js';
import { admins, communityAuditLog, communityStaff, type AdminRole } from '../../db/schema/index.js';
import { forbidden } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { page, type Pagination } from '../../lib/pagination.js';

export type StaffRole = 'moderator' | 'lead';
/** The staff member making a request, with their community role read fresh each time. */
export interface Actor {
  adminId: string;
  name: string;
  role: StaffRole;
}

export async function actorFor(adminId: string, adminRole: AdminRole): Promise<Actor> {
  const [row] = await db
    .select({ name: admins.name, role: communityStaff.role })
    .from(admins)
    .leftJoin(communityStaff, eq(communityStaff.adminId, admins.id))
    .where(eq(admins.id, adminId));
  const role = adminRole === 'admin' ? 'lead' : row?.role;
  if (!row || !role) throw forbidden('You don’t have a community role yet. Ask a community lead to add you.', 'NOT_COMMUNITY_STAFF');
  return { adminId, name: row.name, role };
}

export function assertLead(actor: Actor) {
  if (actor.role !== 'lead') throw forbidden('Only a community lead can do this', 'LEAD_ONLY');
}

/** Append-only. Write it in the same transaction as the change it records. */
export async function audit(
  tx: Executor,
  actor: Actor,
  action: string,
  entry: { targetType?: string; targetId?: string; reason?: string; details?: Record<string, unknown> } = {},
) {
  await tx.insert(communityAuditLog).values({
    id: newId(),
    adminId: actor.adminId,
    adminName: actor.name,
    action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    reason: entry.reason ?? null,
    details: entry.details ?? null,
    createdAt: new Date(),
  });
}

export async function listAudit(
  filters: { action?: string; adminId?: string; targetId?: string; from?: Date; to?: Date },
  pagination: Pagination,
) {
  const rows = await db
    .select()
    .from(communityAuditLog)
    .where(
      and(
        filters.action ? eq(communityAuditLog.action, filters.action) : undefined,
        filters.adminId ? eq(communityAuditLog.adminId, filters.adminId) : undefined,
        filters.targetId ? eq(communityAuditLog.targetId, filters.targetId) : undefined,
        filters.from ? gte(communityAuditLog.createdAt, filters.from) : undefined,
        filters.to ? lte(communityAuditLog.createdAt, filters.to) : undefined,
      ),
    )
    .orderBy(desc(communityAuditLog.createdAt), desc(communityAuditLog.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(rows, pagination);
}
