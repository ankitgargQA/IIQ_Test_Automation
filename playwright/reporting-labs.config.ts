import 'reporting-labs/auto';   // records API calls and browser errors automatically
import * as path from 'path';
import { getEnvConfig } from './src/config/env';

// Same environment selection as playwright.config.ts: TEST_ENV = dev | qa | uat ...
const env = getEnvConfig();
export default {
  title: `SailPoint Access Request - ${env.name.toUpperCase()} - ${env.runId}`,
  project: { name: 'SailPoint Access Request', team: 'QA Automation', url: env.baseUrl },
  metadata: { env: env.name, url: env.baseUrl, run: env.runId },   // chips in the report header

  // one report folder per run: reports/<env>/<timestamp>/reporting-labs
  outputFolder: path.join(env.reportsDirRelative, 'reporting-labs'),
  // ...but ONE history file per environment, shared by all runs - it is what builds the trend chart
  history: { enabled: true, keep: 30, file: path.join('reports', env.name, 'reporting-labs.history.json') },

  // passwords from the properties files / env vars are blanked wherever they would appear
  maskValues: env.secretValues(),

  open: 'on-failure',    // 'always' | 'never'  (never opens in CI)
  // pdf: false,         // skip report.pdf
};