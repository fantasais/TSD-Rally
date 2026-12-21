import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  use: { baseURL: process.env.APP_TEST_URL ?? 'http://127.0.0.1:4173', timezoneId: 'Asia/Kolkata', viewport: { width: 390, height: 844 }, trace: 'retain-on-failure' },
  webServer: process.env.APP_TEST_URL ? undefined : {
    command: `npm run ${process.env.APP_TEST_BUILD === 'production' ? 'preview' : 'dev'} -- --host 127.0.0.1 --port 4173 --strictPort`, url: 'http://127.0.0.1:4173', timeout: 60000, reuseExistingServer: false
  }
})
