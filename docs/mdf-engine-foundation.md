# MDF engine foundation

The MDF board is calculated by the existing synchronous code. This document
covers the engine storage, the mode fence of MDF commands, the pinned rule
dispatch and the published-board route. The accounting tables and their shadow
reconstructor are described in `mdf-ledger-shadow.md`.

## Mode fence

Tagged commands take the shared form of the transaction-level
`mdf-engine-cutover` advisory lock before business effects, under READ COMMITTED,
and hold it until they commit. Card moves and BASIS set mutations are
`legacy-only` writers: unchanged in `legacy`/`shadow`, rejected before any write
in `active` (503 `MDF_WRITER_NOT_CONNECTED`) and `read_only`
(409 `MDF_ENGINE_READ_ONLY`). CNC chat signals are `queued` writers: the fence
rejects them only in `read_only`.

Any change of the engine mode must obtain the exclusive form of the same lock
first. There is no supported way to activate the engine: do not enable it by
manually changing its mode.

## Live command rule bridge

`BACKEND_MDF_PINNED_DISPATCH=true` connects all five existing MDF command events
to the shared pinned rule executor. It requires `BACKEND_STATUS_AUTOMATION=true`.
The flag defaults to **false**, including Compose; enable per environment.
It does not enable disabled rules in the Auto statuses settings.

The server still resolves card membership and current readiness. Before status
writes, it resolves affected baths in their own context. At the first MDF
dispatch in a transaction, it snapshots the enabled MDF and downstream production
composition rule IDs/versions. Later source dispatches reuse that selection;
new rules take effect only in the next transaction. Exact versions are locked and
checked before execution; missing/disabled/edited rules are skipped, not replaced.
Both direct and nested rule audits carry `executionMode=live_command`.

The bridge preserves transaction-wide recursion guards, own-detail-only and
advance-only updates, full-position coverage, uniform order composition,
HDF exclusion and existing audit/outbox. It does not run the legacy and pinned
action paths together. The authoritative CNC AutoCut path is unchanged. Disable
the flag to return to the synchronous dispatch. Failed commands still roll back
as a whole.

`executePinnedMdfAutomation`, the internal port of the pinned rule executor, has
no production caller.

## Published board route

`GET /api/v1/orders/status-board/mdf` returns 503 while
`BACKEND_MDF_PUBLISHED_READS=false` (the default). Nothing publishes data for it;
keep the flag off.

Card moves accept the optional headers `X-Mdf-Source-Token` and
`Idempotency-Key`. The optional `jobId`/`mdfJobId` response fields are never
returned.

## Storage

The `mdf_*` tables of migrations 165, 167, 169, 171, 174 and 175 stay in the
database, and applied migrations are not rewritten. No code writes evidence, observations, comparisons, allocations or
`mdf_recalculation_jobs`; only `mdf_engine_state` is read by live commands.
The database guards remain in force:

- Revisions and lines are append-only; a seal permanently closes membership.
  Source heads and jobs can refer only to sealed revisions.
- Received and accepted versions are separate. Historical source/order/user IDs
  intentionally do not cascade with deletions in operational tables.
- Allocation lines refer to the exact accepted physical cut evidence and detail.
  Overbooking, rework/derived/declaration supply, silent reassignments and
  removal of allocation history are rejected.

No frontend or Hasura direct writes are supported.

## Typed HDF result identities (migration 177)

Migration 177 aligns immutable snapshot validation and label-map projection
with typed `hdf-*` identities. HDF placements retain a separate
`order_hdf_detail_id`; their `order_detail_id` is null, including when both
source tables use the same numeric ID. Typed HDF is excluded from MDF
membership and quantities even when a material name contains MDF; existing
snapshots are not rewritten. Legacy bath readiness/visibility excludes typed HDF
placements; unknown non-HDF placements still block complete composition. Apply
migration 177 before deploying backend readers or relying on mixed/HDF
calculation data.

## Tests

Unit tests run in the standard backend suite. The real PostgreSQL suite of the
storage guards is opt-in via `MDF_ENGINE_INTEGRATION=1` and standard `PG_*`
connection variables. It creates one uniquely named `e2e_mdf_engine_*` schema,
applies migrations 165 and 166, tests constraints/rollback/concurrency, drops that
exact schema and asserts zero residue. No production data is needed. The guards of
migrations 174 and 175 (execution context, command placement) have no tests of
their own: nothing in the application writes those tables.

On the shared ERP host, invoke test/build/typecheck through the required resource
guard with one worker. Do not print connection variables or source secrets into
test output.
