import { defineConfig } from '@playwright/test';
import frontendConfig from './playwright.frontend-ci.config';

// Recordings live outside the repository; the spec skips itself without the directory.
//   MDF_BOARD_BASELINE_DIR=<dir> MDF_BOARD_BASELINE_MODE=record|compare \
//     npx playwright test --config playwright.mdf-board-baseline.config.ts
const directory = process.env.MDF_BOARD_BASELINE_DIR;
const mode = process.env.MDF_BOARD_BASELINE_MODE;
if (directory && mode !== 'record' && mode !== 'compare') {
  throw new Error('MDF_BOARD_BASELINE_MODE must be "record" or "compare"');
}

export default defineConfig({
  ...frontendConfig,
  testMatch: 'mdf-board-baseline.spec.ts',
  // A retry would hide an unstable recording.
  retries: 0,
  // The first page also waits for Vite to compile the application.
  timeout: 240_000,
  // In compare mode a missing recording is a failure, never a silent new one.
  updateSnapshots: mode === 'record' ? 'all' : 'none',
  ...(directory ? { snapshotPathTemplate: `${directory}/{arg}{ext}` } : {}),
  use: { ...frontendConfig.use, locale: 'ru-RU', timezoneId: 'Asia/Almaty' },
});
