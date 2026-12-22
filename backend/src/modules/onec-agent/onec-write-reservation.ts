import { ApiError } from '../../common/errors/api-error';
import type { DatabaseClient } from '../../database/database.types';
import { ONEC_WRITE_ACTIVE_STATES } from './domain/onec-write';

export type OnecWriteEntityType = 'client' | 'film' | 'order' | 'payment';

/**
 * Entities of `ids` that an ERP → 1C write currently holds (plan R8 §6): an intent `in_flight`, `outcome_unknown` or
 * `needs_reconciliation`. While it holds, nothing else may link, relink or merge the entity — only the result of that
 * write and its «Разрешить» change it. Read in the caller's transaction, after the caller's lock on the entity rows
 * (the write takes the same row lock before it creates its intent, so the two never miss each other).
 */
export async function heldByOnecWrite(tx: DatabaseClient, entityType: OnecWriteEntityType, ids: readonly number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = (await tx.query<{ entity_id: string }>(
    `SELECT DISTINCT entity_id FROM onec_write_intents
      WHERE entity_type = $1 AND entity_id = ANY($2::bigint[]) AND state = ANY($3::text[])`,
    [entityType, [...ids], [...ONEC_WRITE_ACTIVE_STATES]],
  )).rows;
  return rows.map((row) => Number(row.entity_id));
}

/** 409 `ONEC_WRITE_IN_PROGRESS` when the write into 1C holds one of the entities. */
export async function assertNotHeldByOnecWrite(tx: DatabaseClient, entityType: OnecWriteEntityType, ids: readonly number[]): Promise<void> {
  const held = await heldByOnecWrite(tx, entityType, ids);
  if (held.length > 0) {
    throw new ApiError(409, 'ONEC_WRITE_IN_PROGRESS',
      'Идёт создание этого объекта в 1С: связь можно изменить после результата или через «Разрешить» в журнале записей в 1С',
      { entityType, entityIds: held });
  }
}
