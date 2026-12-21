# VPS Bootstrap And Deploy

This folder contains scripts for quickly preparing a new VPS for the ERP stack:
Traefik, PostgreSQL, Hasura, backend, freecut (cut optimizer), cad-service
(SVG/DXF milling layouts), and the Bitrix24 CRM integration.

Production source branch is `main`. Pull, build, and deploy production ERP code
from `main`; `feat/backend-erp-prevprod` is retired. Stage integration remains on
`feat/backend-erp-stage1`.

Russian from-scratch deployment runbook for the WHOLE complex (all of the
above) is maintained in the workspace spec folder:
`../spec_erp/docs/operations/full-stack-vps-deployment-from-scratch.ru.md`.
For production backend updates and configuration-only recreation use the
[backend release runbook](../docs/backend-release-runbook.md). It keeps the
existing live Compose file and supplies both the configuration `.env` and the
generated `backend-release.env`. Do not use `up-all.sh` as a production update
shortcut: it selects the test contour's tracked Compose template.

The previous version of this document is preserved byte-for-byte in
[the 2026-09-18 archive](../docs/archive/ops-readme.before-backend-release-2026-09-18.md).

No real secrets are stored here. Copy `ops/templates/env.vps.example` to `.env`
on the VPS and fill real values there. `.env` is ignored by git.

## Docker Compose Source Of Truth

The tracked Compose source-of-truth is
`ops/templates/docker-compose.vps.yml`. The tracked env shape is
`ops/templates/env.vps.example`.

Bitrix24 sync remains disabled until an administrator-created incoming webhook
for `bitrix24.example.com` and a numeric payment-system ID are configured. The
webhook needs CRM plus sale/payment access; keep its complete URL only in `.env`.
Keep `BITRIX24_REQUEST_TIMEOUT_MS` below
`BACKEND_BITRIX24_SYNC_LEASE_MS`; startup validation rejects an unsafe pair.
The default REST admission rate is two requests/second. Limit errors publish a
shared cooldown; only explicit `QUERY_LIMIT_EXCEEDED` and
`OPERATION_TIME_LIMIT` responses are retried.

Safe first rollout order:

1. Apply migrations through
   `087_bitrix24_backfill_checkpoint.sql`.
2. Build/recreate the backend with the webhook, payment-system ID,
   `BACKEND_ENABLE_BITRIX24_SYNC=true`, and
   `BACKEND_BITRIX24_SYNC_RELAY_OWNER=external`. This paused owner prevents the
   in-process scheduler from writing before approval.
3. Run the repository command
   `npm run test:e2e:bitrix24-sync-stage-canary`; it is read-only and refuses
   non-`erp_test` container names.
4. Run
   `npm --prefix backend run crm-sync:backfill -- --dry-run --scope clients`,
   inspect the projection, then run the live `--scope clients` backfill.
   `--scope` is mandatory. A failed live run resumes its durable DB cursor;
   use `--restart` only for an intentional fresh pass.
5. Inspect Contact/Company data in Bitrix24 and obtain explicit approval before
   importing orders and payments.
6. Run dry/live `--scope all`. A completed `clients` checkpoint is separate;
   `all` intentionally verifies clients again before Deals/payments.
7. Only after the `all` backfill succeeds, recreate exactly one backend with
   `BACKEND_BITRIX24_SYNC_RELAY_OWNER=in_process`.

Steps 1–7 are a **first import**, not routine deployment. Once steady-state
sync runs in-process, persist `in_process` in the production configuration;
do not restore `external` on the next deploy. `enabled=true` alone does not
start the scheduler. Check the running container's value and queue progress
after every recreation, not just `/health/ready`.

CRM API deletes move Contact/Company/Deal records to the Bitrix24 recycle bin.
If storage must be released immediately, an administrator must disable the
recycle bin for those CRM types or empty it manually; the sync never tries an
undocumented permanent-delete endpoint.

On a fresh VPS, `ops/setup-vps.sh`/`ops/deploy-stack.sh` create the live
`docker-compose.yml` from that template when the live file is missing. The live
file sits next to `.env`, `data/`, `config/`, `backups/`, and `restore/`.

You can also run the tracked template directly. In that mode, keep `.env` in
the runtime root passed as `--project-directory`; Compose also resolves
`data/`, `config/`, `backups/`, and `restore/` from that same root. The
`--env-file` path should point to that `.env` explicitly.

Rules:

- Commit non-secret stack changes to `ops/templates/docker-compose.vps.yml`.
- Commit new env keys with safe defaults/placeholders to
  `ops/templates/env.vps.example`.
- `ops/deploy-stack.sh` exports `BACKEND_BUILD_SHA` from exact repository HEAD
  and refuses a dirty checkout, a conflicting caller-provided SHA, or a
  backend image whose OCI revision label differs from HEAD. Health endpoints
  publish this identity for immutable rollout qualification.
- The same deploy script forces `BACKEND_BUILD_CONTEXT` to the `backend/`
  directory of that exact clean repository; a conflicting caller context is
  rejected before build.
- A final Compose identity overlay tags the backend image with exact HEAD and
  injects the same SHA as Docker build arg. This also covers existing VPS
  compose files that predate the identity fields in the current template.
- These describe the existing full-stack script, not release-file persistence:
  `deploy-stack.sh` does **not** yet maintain `backend-release.env`, candidate,
  or previous-release files. Do not mix it with the backend-only release-file
  workflow without explicit reconciliation. Use the linked runbook until that
  automation is implemented and verified.
- `ops/install-order-sse-continuous-monitor.sh <40-hex-stage-sha>` requires a
  clean checkout at that exact SHA and installs an immutable user-level runner
  bundle. The prepared systemd timer never executes code from a mutable main
  checkout and is not enabled or started by the installer. Reinstall requires
  the timer to be both disabled and inactive.
- Keep secrets and persistent runtime settings in the VPS `.env`. Generated
  backend image/SHA metadata belongs in `backend-release.env`, not in Git or
  duplicated in the primary `.env`.
- Set `ERP_STACK_ENV=test|prod` explicitly. Test deploys load
  `docker-compose.test.yml` and use `CNC_TELEGRAM_WORKER_ROLE=reader`;
  prod deploys load `docker-compose.prod.yml` and may run
  `CNC_TELEGRAM_WORKER_ROLE=writer`.
- If the live VPS Compose file needs a machine-local path or bind override, keep
  that override out of secrets and mirror any general service/env change back
  into the tracked template.
- Backend runtime flags such as `BACKEND_ENABLE_PRODUCTION_ACTIONS` belong to
  the VPS backend service; frontend runtime flags such as
  `RUNTIME_CONFIG_BACKEND_PRODUCTION_ACTIONS` belong to the Vercel frontend
  project.
- Basis-cut rollout uses `BACKEND_ENABLE_BAZIS_CUT` on the backend and
  `RUNTIME_CONFIG_BAZIS_CUT` on Vercel. The frontend also requires
  `RUNTIME_CONFIG_BACKEND_CUT=true`; rollback disables `BAZIS_CUT` first.
- `BACKEND_BUILD_CONTEXT` controls where the backend Dockerfile is read from.
  Keep `./backend` for a normal one-repo checkout. Use `./repo_erp/backend` for
  the current split VPS layout where the runtime root contains `repo_erp/`,
  `.env`, `data/`, and `config/`.

After backend-only Compose/env changes, **do not rebuild** or select a new
Git revision. Recreate only backend using the currently recorded image and
both env files, as shown in the [configuration-only procedure](../docs/backend-release-runbook.md#3-применить-настройки-без-смены-версии).
The live production Compose must not be overwritten with a tracked test template.

## up-all.sh — whole-complex wrapper

`ops/up-all.sh` is a single entry point for the full `erp_test` complex. It
hard-codes the fixed flags that every operation on this project needs:
`--project-directory <runtime-root>`, `-p erp_test`, `--env-file .env`, and
the tracked `docker-compose.vps.yml`. This prevents running from the wrong
directory, which would render traefik labels and build contexts from empty env.

The file defines `freecut` (cut optimizer) and `cad-service` (SVG/DXF milling
layouts) alongside the core stack, so they come up with the rest. If `.env`
sets `COMPOSE_PROFILES=cnc-telegram`, it also starts the internal Telethon
`cnc-telegram-worker`.

```bash
cd ~/projects/erp_dev

repo_erp/ops/up-all.sh up                  # bring up / update the whole complex
repo_erp/ops/up-all.sh rebuild backend     # rebuild + restart one service
repo_erp/ops/up-all.sh rebuild cad-service # SVG/DXF service
repo_erp/ops/up-all.sh rebuild freecut     # cut optimizer
repo_erp/ops/up-all.sh ps                  # status
repo_erp/ops/up-all.sh logs backend        # tail logs
repo_erp/ops/up-all.sh config              # render merged config (dry check)
```

The wrapper self-locates its runtime root (three levels up from the script), so
it can be invoked from any directory. It refuses a bare `down`/`stop` (that
would stop ERP); use the `-- <raw args>` escape hatch for deliberate one-off
compose subcommands. Preflight checks (`.env` present and no `REPLACE_ME`
placeholders) are warn-only, since `erp_test` is the test contour.

### CNC Telegram worker

Enable in `.env`:

```env
BACKEND_ENABLE_CNC_TELEGRAM=true
COMPOSE_PROFILES=cnc-telegram
TELEGRAM_API_ID=<api-id>
TELEGRAM_API_HASH=<api-hash>
TELEGRAM_CHAT=<chat-id-or-username>
TELEGRAM_ALLOWED_CHAT_ID=<expected-chat-id>
ERP_WORKER_LOGIN=<erp-user-with-cut.manage>
ERP_WORKER_PASSWORD=<password>
```

The normal `cnc-telegram` profile parses valid SVG layouts and does not run an
OCR subprocess or call an OCR service. GLM-OCR is retained only as an explicit
screenshot cross-check fallback under the separate `cnc-telegram-glm` profile,
so its llama server and runner do not reserve CPU, RAM, or swap during normal
operation.

One-time Telethon login:

```bash
repo_erp/ops/cnc-telegram-worker.sh login
```

Manual backfill:

```bash
repo_erp/ops/cnc-telegram-worker.sh backfill 7
```

Logs:

```bash
repo_erp/ops/cnc-telegram-worker.sh logs
```

Temporary GLM fallback and return to SVG-only processing:

```bash
repo_erp/ops/cnc-telegram-worker.sh up-glm
repo_erp/ops/cnc-telegram-worker.sh logs-glm
repo_erp/ops/cnc-telegram-worker.sh up
```

`up-glm` activates `cnc-telegram-glm` for that command, enables the OCR gate,
and switches the worker command and engine to GLM. It waits up to 30 minutes for
the runner healthcheck (including llama reachability) before starting the
worker, so a failed model startup cannot be persisted as a completed OCR pass.
A normal `up` keeps the OCR gate disabled and removes old GLM containers while
preserving the downloaded model volume. For a persisted fallback, set all five:
`COMPOSE_PROFILES=cnc-telegram,cnc-telegram-glm` and
`CNC_ENABLE_GLM_OCR=true`,
`CNC_OCR_COMMAND="python -m cnc_telegram_worker.glm_ocr_client --image {image}"`,
`CNC_OCR_COMMAND_TIMEOUT_SECONDS=720`, plus
`CNC_OCR_ENGINE=glm-ocr-0.9b-q8`. The outer timeout must exceed
`GLM_OCR_CLIENT_TIMEOUT_SECONDS` (660 by default). The engine value participates
in the source fingerprint and must identify the actual OCR implementation.

`deploy-stack.sh` loads a target overlay from `ERP_STACK_ENV`:
`ops/templates/docker-compose.test.yml` or
`ops/templates/docker-compose.prod.yml`. Whenever
`COMPOSE_PROFILES=cnc-telegram` is enabled, it also applies
`ops/templates/docker-compose.cnc-telegram-worker.yml`. Its explicit profile
overrides keep GLM opt-in even when an old live `docker-compose.yml` still has
the former shared profile. This uses Compose `!override`; `deploy-stack.sh`
fails before deployment when Docker Compose is older than `2.24.4`.

For one shared CNC Telegram chat, keep exactly one writer. Prod `.env`:
`ERP_STACK_ENV=prod`, `COMPOSE_PROFILES=cnc-telegram`,
`BACKEND_ENABLE_CNC_TELEGRAM=true`, `CNC_TELEGRAM_WORKER_ROLE=writer`.
Test `.env`: `ERP_STACK_ENV=test`, `CNC_TELEGRAM_WORKER_ROLE=reader`.
Reader downloads and parses Telegram files, but never sends chat messages.

## gen-secrets.sh, ensure-build-repos.sh, up-all.sh provision

`gen-secrets.sh` fills the cryptographic `REPLACE_ME_*` placeholders in `<root>/.env`
(idempotent; never overwrites set values; prints the CAD basic-auth password once;
leaves domains/email and external integration credentials for the operator).

`ensure-build-repos.sh` clones `repo_freecut` and `repo_svgdxf` next to `repo_erp`
if missing (`--dry-run` supported). Closes the cad-service clone gap that
`setup-vps.sh` (freecut-only) leaves open.

`up-all.sh provision` is the first-time orchestrator: ensure-build-repos →
check-env → bring up the whole complex → Hasura
metadata → smoke. DB migrations are gated behind `--migrate <apply|baseline|skip>`
(default `skip`, printing the exact follow-up command). Hasura metadata defaults
to `--hasura bundled` (imports `ops/hasura/metadata.json`); override with
`track`, `apply:PATH`, or `skip`. `--dry-run` prints the ordered plan without
running anything. This is the scripted path; the manual step-by-step is the
"First VPS Run" section below.

`ops/hasura/metadata.json` is a captured baseline of the live Hasura metadata
(`version 3`, all tracked tables + role permissions, no secret values) that
provision imports on a fresh instance. Refresh it after metadata changes with
`ops/export-hasura-metadata.sh` (reads the admin secret inside the Hasura
container; never prints it; `--dry-run` supported).

## apply-migrations.sh — ledgered DB migration runner

The backend has no built-in migration runner; schema lands from a DB dump
restore or by applying `backend/db/migrations/[0-9]*.sql` in order.
`ops/apply-migrations.sh` does the latter safely, tracking applied files in a
`schema_migrations` ledger so re-runs are idempotent. It reaches Postgres via
`docker exec` and resolves the user/db from the container env, so no DB password
enters the host shell.

```bash
cd ~/projects/erp_dev/repo_erp

ops/apply-migrations.sh                      # dry-run (default): what is pending? read-only
ops/apply-migrations.sh status               # applied vs pending + checksum drift, read-only
ops/apply-migrations.sh apply --yes          # apply pending in order, record in ledger
ops/apply-migrations.sh apply --to 032 --yes # apply pending only up to v032, then stop
ops/apply-migrations.sh baseline --yes       # adopt the ledger on an ALREADY-migrated DB
ops/apply-migrations.sh mark-applied --upto 005 --yes  # restored dump already at v005
ops/apply-migrations.sh mark-applied 003 --yes         # skip a single migration (003)
```

Run `baseline` once on a DB migrated as a whole before this ledger existed.
For a restored dump that is only PARTIALLY ahead (real/legacy prod baseline),
`mark-applied --upto NNN` records 001..NNN as applied with REAL checksums (no
false drift), and `mark-applied <version|filename>` marks/skips a single one
(e.g. `003` when prod's `orders_view` is newer). `apply --to NNN` stops after
version NNN — use it to halt before the destructive Variant-B 033/034 while you
extend the conversion map. Selection excludes the manual Variant-B side files
(`*_preflight/_verify/_rollback.sql`) and `*.test.ts`. Override the target with
`--container`, `--user`, `--db`, `--dir`.

### Migrations 274–276 — production rounds («Переделка»): order of rollout

`274_order_rework_rounds` is additive and safe with the previous backend.
`275_order_rework_rounds_stage_boundary` must be applied **only after**:

1. the backend that writes round-aware stage events (commit
   «round-aware stage events», migration A) runs on every instance;
2. the frontend writes production stages through the backend:
   `backendProductionActions` is `true` in the runtime config (check
   `/api/runtime-config`); after 275 direct Hasura writes to
   `production_status_events` are rejected (`STAGE_EVENT_WRITE_REQUIRES_BACKEND`)
   and the Hasura insert/update/delete permissions on that table are removed.

After 275 do not roll the backend back below migration A: the old
`ON CONFLICT (detail_id|order_id, production_status_id)` no longer has an index.

`276_order_rework_round_closure` (closes an open round when the order reaches
«Готов к выдаче»/«Выдан»/«Завершен») goes with 274/275, before the rework flag is enabled.

274 also replaces `apply_detail_stage_mark` (order stage marks from detail
statuses, migration 266): marks are written to and cleared from the order's
current round only, as a backend stage-event writer; marks of earlier rounds
stay as history. While a snapshot with rounds is imported
(`erp.pse_writer = historical_import`) the automation is off — the snapshot
carries the marks of every round. A later migration that redefines
`apply_detail_stage_mark` must keep `round_no` and the writer marker.

Deferred realtime drain (production-round commands queue their realtime
emissions in `order_realtime_deferred`; the backend delivers them with a
non-waiting drain and a 5 s sweeper). **Before any migration or manual DB
maintenance** (`REINDEX`, `CREATE INDEX`, `VACUUM FULL`, `CLUSTER`, `ALTER`,
long `LOCK TABLE`) set `BACKEND_ORDER_REALTIME_DEFERRED_DRAIN=false` and
restart **every** backend instance — each waits for its active attempt and logs
`drain stopped` — or stop the backend; set it back to `true` afterwards. The
queue is kept meanwhile and delivered after re-enabling (SSE invalidation of
round commands is only delayed). `ops/apply-migrations.sh apply` warns while a
drain connection (`application_name = 'erp-order-realtime-drain'`) is active.

Rollback of 275 (only while no production round > 1 exists; otherwise it refuses):
`psql -v ON_ERROR_STOP=1 -f backend/db/rollback/275_order_rework_rounds_stage_boundary.down.sql`
— one transaction: drops the stage-event boundary, restores the «stage once»
indexes and removes the 275 ledger row. Hasura write permissions are not restored.

### auto — one command for a freshly restored prod dump

`auto` replaces the whole manual "path 1b" chain (detect dump level →
mark-applied → delta → Variant B coverage/preflight/verify → view-drift DROP →
sequence realign) with a single fail-closed, idempotent run:

```bash
ops/apply-migrations.sh auto --detect-only   # read-only: per-file PRESENT/PENDING report
ops/apply-migrations.sh auto --yes           # bring the restored dump to the current head
ops/apply-migrations.sh auto --yes --auto-map  # + heuristic conversion-map fill (Variant B)
```

What it does per run:

1. Refuses an empty DB (greenfield → `apply`); an empty-but-restored `orders`
   needs the explicit `--assume-restored`.
2. Probes the EFFECT of every migration file in the dump (per-file probes —
   mid-history holes like the 036/047 incidents are detected honestly) and
   `mark-applied`s what is already there. `003` is never executed on the
   restore path (034 rebuilds `orders_view` canonically).
3. Applies the pending delta in order. `CREATE OR REPLACE VIEW` column-drift
   errors are auto-healed (allowlisted ERP views, dependency check, one retry).
4. Variant B gate before 034: uncovered legacy materials abort with a
   ready-to-review `conversion-map-candidates.sql` artifact; `--auto-map`
   applies those heuristic rows itself and records a `zz_automap_*` ledger
   provenance row. Placement decides cuttability: a material used on order
   DETAILS is always mapped cuttable (known sheet names get real dims;
   unknown names get SENTINEL 1×1×1 dims — list them later via
   `SELECT * FROM sheet_material_types WHERE width_mm = 1` and fill real
   sizes in the SP1 UI); header-only materials stay non-cuttable. Then `034_preflight.sql` is machine-checked, 034 applied, and
   `034_verify.sql` asserted — the 034 ledger entry is written ONLY after
   verify passes; a verify failure writes a persistent `zz_hard_stop_*`
   sentinel that blocks ALL mutating modes until `auto --clear-hard-stop`.
5. The 041 Bazis-layout reset is decided at its slot: fresh label
   infrastructure → runs; pre-existing or case-drifted live templates →
   operator decision (`--skip-041` keep layouts / `--run-041-reset`).
6. Realigns identity sequences (post-restore dup-PK guard) and requires
   `pending: 0` to exit 0. Artifacts (detection report, candidates, preflight/
   verify output) land in `--artifacts DIR` (default
   `<project>/backups/migration-auto-<UTC>/`).

`up-all.sh provision --migrate auto` wires it into the one-command provision.
Rehearsal suite: `npx vitest run --config vitest.migration-auto-integration.config.ts`
(scratch DB in the erp_test postgres container).

## One Script Flow

Use one command on the VPS:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh
```

On the first run it installs Docker, prepares folders, creates `.env`, and then
stops because placeholders are still present. Fill `.env`, make sure DNS points
to the VPS, then run the same command again:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh
```

The second run validates `.env`, checks DNS, deploys the stack, runs smoke
checks, and runs the backend/frontend/e2e test suite. If you want
non-interactive deploy after `.env` is filled:

```bash
sudo ops/setup-vps.sh --yes
```

## Files

- `setup-vps.sh` - the single entrypoint for normal VPS setup.
- `templates/docker-compose.vps.yml` - self-host compose file for this repo.
- `templates/env.vps.example` - safe placeholder env template.
- `templates/pg_hba.vps.conf` - PostgreSQL access rules for Docker and Tailscale.
- `bootstrap-vps.sh` - installs Docker, opens firewall ports, creates folders.
- `check-env.sh` - validates `.env`, CORS origins, placeholders, optional DNS.
- `deploy-stack.sh` - creates missing templates and starts/rebuilds the stack.
- `prune-old-images.sh` - removes old per-revision source images
  (`erp-backend`, `cad-service`, `erp-cnc-telegram-worker`) with plain
  `docker rmi`; other images and dangling images are not touched unless
  `--dangling` is given. Keeps images
  used by any container, images pinned before a deploy (daemon-side tag
  `<repo>:pinned-<epoch>-<image id>`, 7 days), the 3 newest per repository, images younger
  than 24h, tags referenced by `backend-release*.env` / `*release*.yml` in the
  runtime root, and `:local` tags. Fails closed if the root or a release file is
  unreadable. `deploy-stack.sh`, `setup-vps.sh` and `up-all.sh up|rebuild|provision`
  hold a shared host-wide lock (`ERP_IMAGE_LOCK_FILE`, default
  `/tmp/erp-images.lock`) from build until the new containers run and abort if
  pinning the running images fails; cleanup then runs best-effort and is
  skipped while any deploy holds the lock. Disable with `ERP_IMAGE_PRUNE=0`;
  supports `--dry-run`, `--keep N`, `--min-age-hours H`.
  `--dangling` (opt-in; the deploy scripts above never pass it) also removes
  untagged leftovers of the backend `build` stage (label
  `app.erp.image-role=backend-build-stage`, set in `backend/Dockerfile`) that
  are older than the age window and not used by any container. Legacy builds
  (`DOCKER_BUILDKIT=0`) leave that stage image behind after every backend
  build, about 0.3 GB each. Untagged images of other projects and images with
  a registry digest are never touched. The step is skipped while any
  `docker build`, `buildx build`, `compose build` or `compose up --build` client
  runs on the host and stops as soon as one starts; a build that starts in the
  moment before a removal and reuses that stage image as cache fails and has
  to be rerun. Builds that hold the shared lock are never affected.
  `--dangling` also removes the layer images behind every image it deletes: a
  legacy build keeps each Dockerfile step as an untagged image linked by
  `.Parent`, and with the containerd image store `docker rmi` leaves those
  parents on disk. The script walks up from the removed image and removes each
  parent that is untagged, has no registry digest, is not used by a container
  and has no other children; it stops at the first parent that is kept, so base
  images and layers shared with a kept image stay. Not done in `--dry-run`.
  Layers that cannot be settled at once are listed in `ERP_IMAGE_ORPHAN_FILE`
  (default `~/.local/state/erp/image-orphan-layers`, best effort, at most 2000
  ids) and retried by the next `--dangling` run under the same checks: parents
  of images removed by a run without `--dangling`, and the layer a walk stopped
  at because of a running build, a container using it or a Docker error. On a host
  that builds images outside these deploy scripts, schedule it, for example
  every 6 hours:
  `17 */6 * * * bash <repo>/ops/prune-old-images.sh --dangling >> <log> 2>&1`.
- `smoke-vps.sh` - checks HTTPS health endpoints, Hasura CORS preflight, and
  deadline live-schema drift when deadlines are enabled.
- `backup-prod-packet.sh` - default production/stage backup helper. It creates a
  restore-ready packet with main DB, globals without passwords, Hasura metadata,
  runtime evidence, optional CNC media, and checksums.
- `restore-prod-backup.sh` - destructive DB restore helper for a fresh backup.
- `reset-test-vps.sh` - separate opt-in destructive reset for a dedicated test
  VPS: stops the stack/tests, cleans Docker state, reclones the repo, and
  restores `.env`/`restore/` from a temporary backup.
- `apply-hasura-metadata.sh` - applies Hasura `metadata.json`.
- `track-hasura-public-schema.sh` - tracks restored public tables/views in Hasura.
- `run-vps-tests.sh` - installs npm dependencies in Docker volumes and runs
  backend Vitest, frontend/serverless Vitest, and Playwright e2e.

## Freecut Optimization Service

`freecut` is the Rust 2D cut-optimization service. It is built from the sibling
verified `repo_freecut` checkout (fixed build-context `./repo_freecut`; overrides are rejected)
and comes up automatically with the rest of the stack. It is **internal-only**:
attached to the `back` network with no Traefik route and no public domain, so it
is not reachable from the browser. The backend cut module (`modules/cut`) calls
it at `http://freecut:8088` over the internal network (`FREECUT_BASE_URL` with
`FREECUT_OPTIMIZE_TIMEOUT_MS` on the backend side).

The service is standalone (no DB/Hasura/Valkey dependency), so it has no
`depends_on` and starts in parallel. Tuning knobs live in `.env` as
`FREECUT_*` (body/instance/time/restart limits, `FREECUT_MAX_CONCURRENT_OPTIMIZE`,
`FREECUT_OPTIMIZE_QUEUE_WAIT_MS` — keep it below the backend
`FREECUT_OPTIMIZE_TIMEOUT_MS`, `FREECUT_CPUS`, `FREECUT_MEM_LIMIT`); none are
secrets.

Rebuild/recreate only freecut after a source or env change:

```bash
docker compose --env-file .env -f docker-compose.yml up -d --build --no-deps freecut
```

Verify from inside the network (no host port is published):

```bash
docker compose exec freecut curl -fsS http://localhost:8088/health/live
docker compose exec freecut curl -fsS http://localhost:8088/version
```

Note: the first build compiles the Rust release binary and can take several
minutes. `repo_freecut` must be checked out next to `repo_erp` under the
runtime root for the default build context to resolve; `setup-vps.sh` and
`reset-test-vps.sh` clone it automatically when missing (override with
`FREECUT_REPO_URL`).

On an existing VPS that already has a `docker-compose.yml` copied before
freecut was added, `setup-vps.sh` will not overwrite it (templates are copied
only when missing). Add the freecut service from
`templates/docker-compose.vps.yml` to the live compose file and clone
`repo_freecut` next to `repo_erp` before recreating the stack.

## When Domains Are Needed

Choose domains before the first `deploy-stack.sh` run.

The domains must already have DNS `A` records pointing to the new VPS before
the first deploy. Traefik requests Let's Encrypt certificates during startup,
and the HTTP challenge requires ports `80` and `443` on the new VPS to be
reachable by those exact domains.

Use these formats in `.env`:

```env
HASURA_FQDN=hasura-test.example.com
BACKEND_FQDN=backend-test.example.com
FRONTEND_ORIGIN=https://app-test.example.com
HASURA_GRAPHQL_CORS_DOMAIN=https://app-test.example.com
BACKEND_CORS_ALLOWED_ORIGINS=https://app-test.example.com
```

Rules:

- `HASURA_FQDN` and `BACKEND_FQDN` are hostnames only: no `https://`, no slash.
- `FRONTEND_ORIGIN` includes scheme and hostname: no trailing slash.
- The same `FRONTEND_ORIGIN` must be present in both Hasura and backend CORS.
- If a frontend domain changes later, update `.env` and recreate `hasura` and
  `backend`:

```bash
docker compose --env-file .env -f docker-compose.yml up -d --force-recreate hasura backend
```

## First VPS Run

On the new VPS:

```bash
mkdir -p ~/projects/erp_dev/spec_erp
git clone <repo-url> ~/projects/erp_dev/repo_erp
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh
```

`setup-vps.sh` clones the sibling `repo_freecut` into
`~/projects/erp_dev/repo_freecut` automatically when it is missing, so the
freecut service can build in the same pass. Override the source with
`FREECUT_REPO_URL` if needed. To pre-place or pin it manually:

```bash
git clone <freecut-repo-url> \
  ~/projects/erp_dev/repo_freecut
```

Fill `.env`:

```bash
nano ~/projects/erp_dev/.env
```

Generate new secrets on the VPS:

```bash
openssl rand -hex 32
openssl rand -base64 32
```

Use unique values for:

- `PG_PASSWORD`
- `HASURA_MD_PASSWORD`
- `HASURA_ADMIN_SECRET`
- `HASURA_JWT_SECRET`
- `BACKEND_REFRESH_TOKEN_PEPPER`

After DNS is configured and `.env` is filled, run the same setup script:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh
```

If DNS has not propagated but you know the target IP:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh --expected-ip <VPS_PUBLIC_IP>
```

The setup script runs all test suites after a successful deploy/restore/smoke.
For an emergency deploy where tests must be skipped explicitly:

```bash
sudo ops/setup-vps.sh --yes --skip-tests
```

To run the same VPS test suite manually:

```bash
cd ~/projects/erp_dev/repo_erp
ops/run-vps-tests.sh --env-file ../.env
```

## Dedicated Test VPS Reset

`ops/setup-vps.sh` does not wipe Docker state or reclone the repository. For a
full clean rebuild on a dedicated test VPS, run the reset script explicitly:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/reset-test-vps.sh --confirm erp_test --yes \
  --all-docker \
  --prune-images \
  --prune-builder
```

The `--confirm` value must match `COMPOSE_PROJECT_NAME` from `.env`. The script
backs up the current `.env` and `restore/`, removes the checkout, reclones the
current branch from `origin`, restores those files, and then stops. It does not
run `setup-vps.sh`; run deploy/restore/test after the reset:

```bash
sudo ops/setup-vps.sh --yes \
  --expected-ip <VPS_PUBLIC_IP> \
  --restore-backup restore \
  --require-restore-backup
```

If a DB backup is already uploaded to the VPS and should be restored during
setup, pass either a dump file or a directory:

```bash
sudo ops/setup-vps.sh --yes --restore-backup restore
```

`--restore-backup` runs after the stack is deployed and before smoke checks.
When the path is a directory, the script picks the newest `*.dump`,
`*.backup`, or `*.pgdump` file, excluding `pre_restore` and `logs`. If a
matching `*global*.sql` or `*global*.sql.gz` file is present in the same
directory tree, globals are restored too. If a `metadata.json` or archive
containing `metadata.json` is present near the backup, Hasura metadata is
applied after the DB restore. You can also pass it explicitly:

```bash
sudo ops/setup-vps.sh --yes \
  --restore-backup restore \
  --hasura-metadata restore/hasura_metadata.tar.gz
```

Supported metadata inputs are `metadata.json`, `.tar`, `.tar.gz`, `.tgz`, and
`.zip` archives containing `metadata.json`. The script uses
`HASURA_ADMIN_SECRET` from `.env`.

If no metadata is found, the script falls back to tracking public tables/views
in Hasura metadata so GraphQL exposes the restored schema. Missing backup path
or empty backup directory is a non-fatal skip by default; use strict mode when
the restore must happen:

```bash
sudo ops/setup-vps.sh --yes --restore-backup restore --require-restore-backup
```

## Frontend/Vercel Values

For a frontend that talks directly to this VPS stack, set:

```env
VITE_HASURA_GRAPHQL_URL=https://<HASURA_FQDN>/v1/graphql
VITE_API_URL=https://<BACKEND_FQDN>
```

Backend feature flags are controlled by the existing frontend flags, for
example:

```env
VITE_USE_BACKEND_AUTH=true
VITE_USE_BACKEND_PERMISSIONS=true
VITE_USE_BACKEND_ORDERS_READ=true
VITE_USE_BACKEND_ORDERS_WRITE=true
VITE_USE_BACKEND_PAYMENTS=true
VITE_USE_BACKEND_PRODUCTION_ACTIONS=true
VITE_USE_BACKEND_USERS=true
VITE_USE_BACKEND_ORDER_EXPORT=true
VITE_USE_BACKEND_VLM=true
```

On Vercel runtime-config deployments, use matching `RUNTIME_CONFIG_*` keys, for
example `RUNTIME_CONFIG_BACKEND_PRODUCTION_ACTIONS=true`. Do not set backend
server flags such as `BACKEND_ENABLE_PRODUCTION_ACTIONS` in the frontend Vercel
project unless that project is actually running the NestJS backend.

## Updating An Existing VPS

For an existing production backend, use the
[backend release runbook](../docs/backend-release-runbook.md). It separates
configuration-only recreation from a code release, generates version metadata
automatically, retains a rollback version, and checks Bitrix queue progress.
All shell commands there are single-line and initialize their own session
helpers; no stale container IDs from previous deploys are assumed.

Whole-stack `setup-vps.sh`/`deploy-stack.sh` is a separate workflow. It may
rebuild/start other services and add overlays; it is not a substitute for
applying one backend setting. After adopting the release-file workflow, those
scripts are not release-state-aware until explicitly updated.

When `BACKEND_ENABLE_DEADLINES=true`, `smoke-vps.sh` also checks the live
business DB for `deadline_events.idempotency_key` and
`uq_deadline_events_idempotency_key`. This prevents deploying deadline-enabled
backend code against a database that has not received the additive Deadline
Engine idempotency migration.

If only backend CORS changed, follow the configuration-only procedure; keep the
same backend image. Hasura changes, migrations, frontend and other services
require their own scoped update. Preserve existing CORS origins and allow only
the exact verified Bitrix portal origin; do not allow `*` or `null` as a shortcut.

## Creating A Production Backup Packet

Use `backup-prod-packet.sh` as the default backup flow before migrations,
restore rehearsals, or prod-to-stage refreshes. It resolves the Compose project
name automatically: `--compose-project-name`, caller `COMPOSE_PROJECT_NAME`,
`.env`, running Docker labels, then Compose config name.

```bash
cd ~/projects/erp_dev/repo_erp
ops/backup-prod-packet.sh \
  --project-dir ~/projects/erp_dev \
  --env-file ~/projects/erp_dev/.env \
  --compose-file ~/projects/erp_dev/docker-compose.yml \
  --backup-root ~/projects/erp_dev/backups/prod-packets \
  --include-cnc-media
```

Verify the latest packet:

```bash
PACKET_DIR="$(ls -td ~/projects/erp_dev/backups/prod-packets/erp-backup-packet-* | head -n1)"
(cd "$PACKET_DIR" && sha256sum -c SHA256SUMS)
sha256sum -c "$PACKET_DIR.tar.gz.sha256"
```

Do not add `--include-cnc-worker-data` by default: worker `/data` can contain
Telegram session material. Use it only for an explicit full worker-state backup.

## Restoring A Production Backup

Upload the backup to the VPS, for example into `~/projects/erp_dev/restore`.

For the normal one-script flow, prefer:

```bash
cd ~/projects/erp_dev/repo_erp
sudo ops/setup-vps.sh --yes --restore-backup restore --require-restore-backup
```

Then run:

```bash
ops/restore-prod-backup.sh \
  --project-dir "$HOME/projects/erp_dev" \
  --env-file "$HOME/projects/erp_dev/.env" \
  --compose-file "$HOME/projects/erp_dev/docker-compose.yml" \
  --main-dump "$HOME/projects/erp_dev/restore/latest.dump" \
  --confirm-db erpdb
```

With globals:

```bash
ops/restore-prod-backup.sh \
  --project-dir "$HOME/projects/erp_dev" \
  --env-file "$HOME/projects/erp_dev/.env" \
  --compose-file "$HOME/projects/erp_dev/docker-compose.yml" \
  --main-dump "$HOME/projects/erp_dev/restore/latest.dump" \
  --globals-dump "$HOME/projects/erp_dev/restore/globals.sql.gz" \
  --restore-globals \
  --confirm-db erpdb
```

The restore script stops Hasura, creates a pre-restore dump when the target DB
already exists, drops/recreates `PG_DB`, restores the dump, then starts Hasura.
`setup-vps.sh --restore-backup ...` also applies Hasura metadata when supplied
or found near the backup. Without a metadata file it tracks restored public
tables/views as a fallback; this fallback does not replace a full production
Hasura metadata backup for custom relationships or permission rules.


### 1C agent integration after a restore

The backup packet contains the schema of the 1C data copy (`onec_etl_*`) but not its data. After
`restore-prod-backup.sh` every 1C source has a new generation and publishing configuration to agents is
blocked until each agent sends a heartbeat after the restore. Then, per agent:

1. Wait for a fresh heartbeat on «Интеграция 1С → Агенты» (publishing unblocks automatically).
2. Publish the configuration with mode `PauseEtl`. Wait until the agent reports the new version
   (`activeConfigVersion`).
3. On the «ETL» tab start «Полная выгрузка» (`start_full_sync`). Check the new baseline on «Данные 1С».
4. Publish the configuration with mode `Normal`.

Runs the agent had started before the restore are refused with `409 RUN_GENERATION_CLOSED`. The agent
blocks them for the operator to resolve.

### DB reader agents after a restore

`restore-prod-backup.sh` writes `RESTORE_INCOMPLETE` in the project directory before it drops the database and renames
it once the database is complete, before the services start again: if the file exists, the restore did not finish
(even if the script was killed) — the database is not usable, do not start writers. `ops/deploy-stack.sh` (and so
`setup-vps.sh`) and `ops/up-all.sh up|rebuild|provision` refuse to start the stack while the file exists. Repeat the restore directly — only `postgresdb`
needs to run (`docker compose up -d postgresdb`), then `ops/restore-prod-backup.sh` with the same arguments. The
repeated run does not dump the partly restored database: it keeps the last known-good pre-restore backup named in the
file (`pre_restore=`) as the recovery source.

Right after the data section `restore-prod-backup.sh` revokes every key of the DB reader agents in the restored
database (reason `restore`, one audit row each) and pauses the connector (`db_reader.state.operator_paused`); the
failure trap does the same on a partly restored database (only once the original database was dropped). With
`BACKEND_ENABLE_DB_READER_HTTP=true` the script refuses `--no-stop-writers`: a running backend would accept restored
keys while the data loads. The agents' API answers `503` until the operator lifts the pause — only after all of:

1. The reader replica follows the restored database. A restore through this script (drop/create/pg_restore in the
   same cluster) is replayed by the streaming replica itself; check that `postgres-reader` is in recovery and
   replaying (`SELECT pg_is_in_recovery(), pg_last_wal_replay_lsn();` on the replica, lag near zero). A restore onto a
   new cluster or a new VPS needs the replica rebuilt instead: `ops/db-reader/bootstrap-roles.sh`, then
   `ops/db-reader/replica-init.sh --reseed` (it recreates the slot `erp_reader_slot`).
2. The connector roles are as intended: `erp_db_reader` may log in only if `bootstrap-roles.sh` gave it LOGIN on this
   cluster (a globals restore leaves it NOLOGIN).
3. Migrations of the restored database are applied (`ops/apply-migrations.sh`, which runs the connector's migration
   barrier) and the column grants are refreshed: `SELECT db_reader.refresh_grants();` on the primary.

Then lift **only the restore pause** — the statement must report `UPDATE 1`:

```sql
UPDATE db_reader.state SET operator_paused = false, operator_paused_reason = NULL
 WHERE operator_paused AND operator_paused_reason = 'restore' AND NOT migration_paused;
```

`UPDATE 0` means the connector is paused for another reason — most importantly `refresh_grants()` pauses it itself
when it finds column privileges wider than the policy allows (a restored dump with an extra `GRANT`): read
`operator_paused_reason`, correct and verify the grants, run `refresh_grants()` again, and never clear such a pause
by hand. Then issue new keys on «Конфигурация → Доступ → Агенты чтения БД» (permission `db_reader.manage`).

## DB reader replica watchdog

`ops/db-reader/watchdog.sh` protects the primary's disk from the replica of the DB reader connector. Install it in the
host crontab of the user that runs docker (every minute). The log directory must exist first (cron opens the log
before the script starts):

```
mkdir -p /path/to/project/logs
PROJECT_DIR=/path/to/project DB_READER_WATCHDOG_DRY_RUN=1 /path/to/project/repo_erp/ops/db-reader/watchdog.sh; echo "exit $?"
( crontab -l 2>/dev/null; echo '* * * * * PROJECT_DIR=/path/to/project /path/to/project/repo_erp/ops/db-reader/watchdog.sh >> /path/to/project/logs/db-reader-watchdog.log 2>&1' ) | crontab -
```

The dry run must end with `exit 0`; two minutes after installing, `logs/db-reader-watchdog/` must have a fresh `lock`
file (the cron entry runs).

It trips when free space on the data disk drops below 8 GB, the slot `erp_reader_slot` retains more than 1.5 GB of
WAL (or is `lost`/`unreserved`), the replica's received−replayed WAL stays above 512 MB for 10 minutes, or the replica
does not answer for 10 minutes (thresholds: `DB_READER_WATCHDOG_MIN_FREE_GB`, `…_MAX_RETAINED_MB`, `…_MAX_LAG_MB`,
`…_GRACE_MIN`). A trip pauses the connector (`operator_paused`, reason `watchdog: …`), stops the replica, drops the
slot once inactive and writes `db_reader.watchdog.tripped` to `audit_log`. Without the slot the watchdog does nothing.
`DB_READER_WATCHDOG_DRY_RUN=1` reports the decision without acting.

A failed pause or audit write ends the run with exit code 1 and is retried by the next run (`pause.pending`,
`trip.<id>.sql` / `audit.<id>.sql` in `logs/db-reader-watchdog/`; each audit row has its own id, a retry never
duplicates it; a recorded trip becomes an audit row only once the slot is confirmed gone).

`replica-init.sh` copies the cluster at most `DB_READER_BASEBACKUP_MAX_RATE` per second (default `24M`; `32k`..`1024M`,
the unit is required): an unlimited copy stalls a shared host. The streamed WAL is not rate-limited: the copy is
stopped if free disk falls below `DB_READER_WATCHDOG_MIN_FREE_GB` (default 8) while it runs (the watchdog itself is
held off by its lock during a reseed). A failed or interrupted run — also a signal to the script alone — stops its
base backup container (`db-reader-basebackup-<pid>`), waits until the slot it created is inactive and drops it.

After a trip: free the disk or fix the cause, `PROJECT_DIR=… ops/db-reader/replica-init.sh --reseed`, then lift the
pause (only a watchdog pause, `UPDATE 1` expected):

```sql
UPDATE db_reader.state SET operator_paused = false, operator_paused_reason = NULL
 WHERE operator_paused AND operator_paused_reason LIKE 'watchdog:%' AND NOT migration_paused;
```

## Common Failures

Hasura CORS still fails:

```bash
cd ~/projects/erp_dev
repo_erp/ops/smoke-vps.sh --project-dir . --env-file .env --compose-file docker-compose.yml
docker compose --env-file .env -f docker-compose.yml exec -T hasura printenv HASURA_GRAPHQL_CORS_DOMAIN
```

If the env is correct but the browser still fails, recreate Hasura:

```bash
cd ~/projects/erp_dev
docker compose --env-file .env -f docker-compose.yml up -d --force-recreate hasura
```

Let's Encrypt certificate is not issued:

- Check DNS `A` records for `HASURA_FQDN` and `BACKEND_FQDN`.
- Check VPS firewall allows ports `80` and `443`.
- Check no other service is using ports `80`/`443`.

Backend health fails:

```bash
cd ~/projects/erp_dev
docker compose --env-file .env -f docker-compose.yml logs --tail=200 backend
```

Postgres is not reachable:

- Keep `PG_BIND_IP=127.0.0.1` for local-only DB.
- Use a Tailscale IP only when remote backup/restore/admin access is required.
- Do not use `PG_BIND_IP=0.0.0.0` for production without hardening firewall and
  `pg_hba.conf`.
