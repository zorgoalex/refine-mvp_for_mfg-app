# MDF shadow comparison

The optional backend observer compares the existing server return-preview source
model with an independent candidate calculation. It does **not** change the
board, orders, details, manual moves, accepted evidence, allocations, or jobs.

Enable `BACKEND_MDF_SHADOW_INTAKE=true` and
`BACKEND_MDF_SHADOW_COMPARE=true` after migrations 165–167, 169 and 171. Both default
to false. The engine must remain `legacy` or `shadow`. Disable the comparison
flag to stop polling; an already-running bounded diagnostic transaction may
finish. This does not disable existing business logic.

One committed intake observation is examined per 60-second tick. The observer
uses a global nonblocking lock and a repeatable-read transaction. Limits:
100 connected owners, 250 sources, 5,000 composition rows, 1,000 explicit commands,
10,000 frozen command lines, 15 seconds of snapshot
work, 5 seconds per SQL statement. Hidden and older connected sources participate;
the legacy readiness window is two calendar months. Exceeded limits produce a
blocked report, not truncated success. Transient failures retry with backoff;
after three attempts they produce a blocked report. Other observations can proceed.

## Reading results

Authorized operators can inspect diagnostic tables with SQL; no new public API
or Hasura write access is provided:

```sql
SELECT c.created_at, c.source_kind, c.source_id, c.status, c.duration_ms,
       c.algorithm_version,
       c.report->'differenceCount' AS raw_differences,
       c.report->'comparableDifferenceCount' AS comparable_differences,
       c.report->'unverifiedDifferenceCount' AS unverified_differences,
       r.actor_user_id, r.request_id,
       c.report->'issues' AS issues,
       c.report->'columns' AS columns,
       c.report->'positions' AS positions
FROM mdf_shadow_comparisons c
JOIN mdf_evidence_revisions r USING (source_kind, source_id, revision_key)
ORDER BY c.created_at DESC LIMIT 50;

SELECT source_kind, source_id, attempts, next_attempt_at, error_code
FROM mdf_shadow_comparison_attempts ORDER BY next_attempt_at LIMIT 50;
```

Reports are immutable and keyed by observation plus algorithm version. They
compare **current state at the recorded snapshot**, not the state at the earlier
event. `triggerSuperseded` records a changed source digest. This is explicitly
`surface=legacy-server-return-model`, not browser filter/visibility parity or a
simulation of all auto-status rule actions.

Version `source-scope-v3` uses the pure `resolveMdfSourceColumn` resolver for all
three source kinds. Its inputs are complete **own** composition/statuses, cut
confirmation, manual visual target and allocation readiness (ready/not-ready/
unknown). Discovery, material/identity matching and allocation remain separate
responsibilities. No date, visibility filter or order-header status enters this
resolver. It is connected to shadow only; legacy production readers/handlers
have **not** been switched to it.

- CNC: cut confirmation (including visual manual completion) plus all own
  details at least packed, or all own details at least issued, means terminal.
- BASIS: all own details at least packed means terminal without a CNC signal.
- Bath: all own details at least packed means terminal; all at least laminated
  means laminated, without an additional preliminary cut-readiness gate.
  Otherwise automatic readiness requires the allocation planner's decision.
- Manual visual placement is preserved below automatic terminal priority. It
  does not create physical supply. Actual backwards correction is a separate
  command that must change the underlying facts/statuses.
- Empty/incomplete composition, missing relevant thresholds and invalid
  source-kind/manual-column combinations fail closed.

`columns` contains old/candidate placement, calculation `reason`, `comparable`
and issues preventing comparison.
`positions` and `orders` contain position-local cut-not-rolled, rolled, credited
quantities and remaining demand for known live MDF positions. The independent
legacy arithmetic is checked against the frontend formula. Candidate physical
quantities use strictly linked raw CNC completion and validated explicit command
proofs described below; manual/BASIS facts without immutable provenance and unfrozen whole-order declarations are reported
as gaps, not accepted manufacturing evidence. Candidate raw rework remains in
statistics but grants no normal-demand credit.

Candidate quantity semantics are `observed-cnc-and-audited-command-proofs`. A zero
is zero **observed evidence**, not proof that no work occurred. Each position and
order has `comparable` and `issues`; manual/BASIS provenance, historical
lamination, different historical scope and rework-statistics semantics prevent
quantity comparison. Unresolved or unfrozen membership conservatively blocks
all quantities in the connected scope, not just its resolved subset. An order
is comparable only when every one of its positions is comparable. Comparability
is local to these diagnostic projections, never verification of the baseline.

Old/hidden bath consumption and accepted allocations without verified baseline
mapping block allocation comparison. A manual ready column does not create
physical cut supply. Unknown manual/BASIS supply (including automatic terminal
BASIS placement from packed/issued statuses outside the visible window) also
blocks an apparently definitive not-ready result for baths. Allocation output, when possible, is a
proposal only.

From v2, `differenceCount` retains all raw differing columns/positions;
`comparableDifferenceCount` counts only comparable differing rows, and
`unverifiedDifferenceCount` counts the rest. The two sum to `differenceCount`.
Multiple differing fields in one position count as one row, not several defects.
`differences` means at least one **comparable** diagnostic row differs; it still
does not prove a business bug. `blocked` can have a nonzero raw difference count
when every difference is unverified. It also covers equality and limits/missing
inputs. Version v1 reports retain their original semantics and are never
overwritten; a new version may compare the same observation's current state.
There is deliberately no `match`
status, and `cutoverReady` is always false: baseline and producer migration are
not complete. These reports cannot authorize active cutover.

Tests: backend `src/modules/mdf-board`, real PostgreSQL tests opt in through
`MDF_ENGINE_INTEGRATION=1`; frontend parity in
`src/pages/orderStatusBoard/model.test.ts`. Run heavy checks through the project
resource guard and with one Vitest worker.

## Explicit command journal

With intake enabled, manual production-card PUT, DELETE and confirmed production
return also append to `mdf_shadow_commands`. Orders are not part of this producer
increment. The source's normalized own membership is captured at the command
point, before forward automation; each explicit command survives a later generic
dispatch for the same card. Production-return preview and idempotent replay do
not append. Feature off performs no extra source reads or hook registration.

```sql
SELECT c.observation_id, c.source_kind, c.source_id, c.command_kind,
       c.target_column, c.target_stage_id, c.target_stage_code, c.preview_digest,
       c.audit_event_id, c.composition_digest, r.actor_user_id, r.request_id
FROM mdf_shadow_commands c
JOIN mdf_evidence_revisions r USING (source_kind, source_id, revision_key)
ORDER BY c.observation_id DESC LIMIT 50;
```

`manual_move` records user intent, `manual_clear` only removes visual placement,
and `production_return` records an explicit correction with the actual selected
stage and preview digest. Clearing a visual override does not delete an earlier
journal entry. Source-local append order is `observation_id`; it is not a global
production chronology or an active-mode correction fence. Audit UUID deliberately
has no retention-coupled foreign key. Command, existing audit, receipt, frozen
membership and journal commit or roll back together. Reused causes with changed
immutable metadata conflict. Intake verifies the persisted audit's event, entity,
actor, request and target, plus actual return stage ID and preview digest; absent
or mismatched audit rolls back the transaction. Receipt lines are **derived membership only**, not
physical work; ready baths never manufacture anonymous cut supply.

The composition digest ignores timestamps, visual columns and completion flags;
it includes row identity, quantities, relevant-material eligibility, rework and
resolution/whole-order flags. It is not a dimensions/material-version receipt.
The separately bound receipt digest includes command/audit/actor/request/cause
metadata and the raw command-point snapshot. Comparison observations retain the
raw-row digest so `triggerSuperseded` remains a like-for-like check.

Comparator **v3 consumes the journal for diagnostic projection only**; receipts
remain unaccepted. `proofs` reports per-source cut/lamination flags, contributing
command revisions, command count and blocking issues. It validates the sealed
manual receipt, actual audit (actor/request/entity/target, return stage/digest),
observation, composition digest and exact frozen membership. Missing/expired audit
is unknown provenance. Only `EXPLICIT_COMMAND_UNVERIFIED` is retired locally;
`SHADOW_ONLY`/`INCOMPLETE_PRODUCER_COVERAGE` remain report-level limitations, and
other observation issues block proof. Legacy v1/v2 reports remain immutable.

- Explicit CNC/BASIS move to `completed` confirms its own cut portion; explicit
  bath move to `baths_laminated` confirms its own laminated portion. Terminal
  archive placement alone is not a physical confirmation.
- Same-source reconfirmation replaces proof, never adds another shipment. Raw
  CNC and manual confirmation of the same source count once. Independent CNC
  and BASIS portions add; normal readiness remains capped per order position.
- `manual_clear` removes visual placement only; recorded work survives.
- Confirmed return to `parsed` revokes that source's cut proof. Return to
  `completed` preserves earlier cut. Bath return to `baths`/`baths_ready` revokes
  lamination, while `baths_laminated` preserves earlier lamination. Return never
  creates missing physical proof and never revokes independent sources.
  These are the owning command's validated stage bands, including custom stages;
  a later catalogue edit does not reinterpret the historical return.
- Current effective raw CNC confirmation remains authoritative, subject to the
  existing completion-returned barrier. This is not replay of CNC event history.
- Any observed command composition differing from current composition blocks
  that source, including changes back to a formerly observed composition. New
  quantity cannot inherit old manual proof. Frozen journal members participate
  in ownership discovery even after current membership is removed/reassigned.
  Timestamp/visual changes alone do not change the composition digest.
- Known bath lamination can contribute observed quantities, but historical
  consumption still blocks allocation until reservation baseline is verified.
  Bath readiness never manufactures cut supply.

Reports always set `cutoverReady=false`. Unknown history and unobserved lifecycle
changes remain baseline/producer gaps. Do not treat journal presence as proof
that quantities have been accepted, allocations exist, or historical evidence is
complete. Acceptance, composition/demand preflight and remaining producer
migration are required before activating the new engine. Disable intake
to stop new entries without removing history; rollback of the backend leaves the
additive diagnostic table intact.

## Live command rule bridge

`BACKEND_MDF_PINNED_DISPATCH=true` connects all five existing MDF command events
to the shared pinned rule executor. It requires `BACKEND_STATUS_AUTOMATION=true`.
The new flag defaults to **false**, including Compose; enable per environment.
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
HDF exclusion, existing audit/outbox and shadow observation. It does not run
the legacy and pinned action paths together. The authoritative CNC AutoCut path
is unchanged. Disable the new flag to return to the old synchronous dispatch.

This is **not** the accepted-evidence accounting cutover: current resolver output
does not become verified physical evidence. Quantity formulas, allocation,
asynchronous queue, engine mode and historical baseline remain unchanged. Failed
commands still roll back as a whole; no durable receipt-survival guarantee is
introduced by this bridge.

## Removed accepted-evidence engine

The engine that was meant to follow the shadow stage has been removed: accepted
evidence allocation, the recalculation job worker (`BACKEND_MDF_JOB_WORKER`),
publication, manual moves and BASIS set creation through its queue, and the
browser client. It never ran in production. What remains:

- The tables of migrations 165, 166, 174 and 175. Applied migrations are not
  rewritten; only receipt intake of the shadow observer writes evidence and jobs.
- The mode fence. Tagged commands take the shared cutover lock before business
  effects under READ COMMITTED. Card moves and BASIS set mutations are
  `legacy-only` writers: unchanged in `legacy`/`shadow`, rejected before any
  write in `active` (503 `MDF_WRITER_NOT_CONNECTED`) and `read_only`
  (409 `MDF_ENGINE_READ_ONLY`). There is no supported way to activate the engine.
- `GET /api/v1/orders/status-board/mdf`, which returns 503 while
  `BACKEND_MDF_PUBLISHED_READS=false` (the default). Nothing publishes data for
  it any more; keep the flag off.
- The optional headers `X-Mdf-Source-Token` and `Idempotency-Key` of card moves
  and the optional `jobId`/`mdfJobId` response fields. The server no longer
  returns these fields.
- `executePinnedMdfAutomation`, the internal port of the pinned rule executor
  described above. It has no production caller.

## Typed HDF result identities (migration 177)

Migration 177 aligns immutable snapshot validation and label-map projection
with typed `hdf-*` identities. HDF placements retain a separate
`order_hdf_detail_id`; their `order_detail_id` is null, including when both
source tables use the same numeric ID. Typed HDF is excluded from MDF
membership and quantities even when a material name contains MDF; existing
snapshots are not rewritten. Legacy bath readiness/visibility and the shadow
comparison scope exclude typed HDF placements; unknown non-HDF placements
still block complete composition. Apply migration 177 before deploying
backend readers or relying on mixed/HDF calculation data.
