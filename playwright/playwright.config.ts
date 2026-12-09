import { defineConfig, devices } from '@playwright/test';
import * as path from 'path';
import { getEnvConfig } from './src/config/env';
import reportingLabs from './reporting-labs.config';

// Environment is selected with TEST_ENV (dev | qa | uat | ...), default "dev".
const env = getEnvConfig();
const t = env.timeouts;

const browserMap = {
  chromium: devices['Desktop Chrome'],
  firefox: devices['Desktop Firefox'],
  webkit: devices['Desktop Safari'],
};
const selected = (process.env.BROWSERS || 'chromium')
  .split(',')
  .map((b) => b.trim().toLowerCase())
  .filter((b): b is keyof typeof browserMap => b in browserMap);

export default defineConfig({
  testDir: './tests',
  testIgnore: [
  '**/TempDebugScripts/**',
],
  outputDir: path.join('test-results', env.name, env.runId),
  globalSetup: require.resolve('./src/global/globalSetup'),

  timeout: t.test,
  expect: { timeout: t.expect },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: env.retries,
  workers: env.workers,

  reporter: [
    
    ['list'],
    ['html',  { outputFolder: path.join(env.reportsDirRelative, 'html'), open: 'never' }],
    ['junit', { outputFile: path.join(env.reportsDirRelative, 'junit.xml') }],
    ['json',  { outputFile: path.join(env.reportsDirRelative, 'results.json') }],
    ['reporting-labs', reportingLabs],
    [
      './src/reporters/excelSummaryReporter.ts',
      { outputFile: path.join(env.reportsDirRelative, 'execution-summary.xlsx'), envName: env.name, baseUrl: env.baseUrl, runId: env.runId },
    ],
  ],

  use: {
    baseURL: env.baseUrl,
    headless: env.headless,
    ignoreHTTPSErrors: env.ignoreHttpsErrors,
    actionTimeout: t.action,
    navigationTimeout: t.navigation,
    launchOptions: { slowMo: env.slowMo },
    screenshot: 'on',
    video: 'on', // 'off' | 'on' | 'retain-on-failure' | 'on-first-retry'
    trace: 'off', // 'on-first-retry' or 'retain-on-failure' are common in CI
  },


  // projects: [
  //   {
  //     name: 'Microsoft Edge',
  //     use: {
  //       ...devices['Desktop Edge'],
  //       channel: 'msedge', // Uses the installed Microsoft Edge browser
  //     },
  //   },
  // ],
  projects: (selected.length ? selected : ['chromium' as const]).map((name) => ({
    name,
    use: { ...browserMap[name] },
  })),

  
});


