// Stage-only integration harness. Credentials stay in child environment, never logs/argv.
import { execFileSync, spawnSync } from 'node:child_process';
const url = new URL(execFileSync('docker', ['exec','erp_test-backend-1','printenv','DATABASE_URL'], { encoding: 'utf8' }).trim());
// The stage DB host (Tailscale) is private: it comes from .env, never from the repository.
const stageDbHost = (process.env.ERP_STAGE_DB_HOST ?? '').trim();
if (!stageDbHost) throw new Error('ERP_STAGE_DB_HOST is required (stage DB host from .env)');
url.hostname = stageDbHost;
// URL silently keeps the old host on an invalid value (a port, a space): refuse instead.
if (url.hostname !== stageDbHost.toLowerCase()) throw new Error('ERP_STAGE_DB_HOST must be a bare host name or address');
const result = spawnSync('./node_modules/.bin/vitest', ['run','backend/src/modules/orders/adapters/order-catalog-lines.integration.test.ts','backend/src/modules/crm-sync/reverse/bitrix24-conversion-deadlines.integration.test.ts','--maxWorkers=1','--no-file-parallelism'], {
  stdio: 'inherit', env: { ...process.env, ERP_ORDER_CATALOG_TARGET_ENV: 'backend-test', ERP_ORDER_CATALOG_TEST_DATABASE_URL: url.href, ERP_CONVERSION_TEST_TARGET_ENV: 'backend-test', ERP_CONVERSION_TEST_DATABASE_URL: url.href },
});
process.exitCode = result.status ?? 1;
