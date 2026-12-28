import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './tests', timeout: 120_000, fullyParallel: false, workers: 1, retries: 0,
  globalSetup: './global-setup.ts',
  use: { baseURL: process.env.ARIS_E2E_WEB, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1440, height: 900 } } }],
})
