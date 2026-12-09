import { FullConfig } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { EnvConfig, getEnvConfig, PROJECT_ROOT } from '../config/env';
import { getRepository } from '../data/repository';

const RUN_FOLDER = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/;

/** Deletes the oldest timestamped run folders (reports + test-results) so only `reports.keep` remain. */
function pruneOldRuns(env: EnvConfig): void {
  if (env.keepRuns <= 0) return;
  for (const base of [path.join(PROJECT_ROOT, 'reports', env.name), path.join(PROJECT_ROOT, 'test-results', env.name)]) {
    if (!fs.existsSync(base)) continue;
    const runs = fs
      .readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && RUN_FOLDER.test(d.name) && d.name !== env.runId)
      .map((d) => d.name)
      .sort();
    for (const old of runs.slice(0, Math.max(0, runs.length - (env.keepRuns - 1)))) {
      fs.rmSync(path.join(base, old), { recursive: true, force: true });
    }
  }
}

/** Runs once before the suite: validates configuration + Excel and prints a run banner. */
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const env = getEnvConfig();
  fs.mkdirSync(env.reportsDir, { recursive: true });
  fs.mkdirSync(env.authDir, { recursive: true });
  pruneOldRuns(env);

  const repo = getRepository(); // throws early on missing sheet / bad dataset reference
  const lines = [
    '------------------------------------------------------------',
    ` Environment : ${env.name}`,
    ` Run         : ${env.runId}   (reports/${env.name}/${env.runId})`,
    ` SailPoint   : ${env.baseUrl}`,
    ` Test data   : ${env.testDataFile}`,
    ` Sheet       : ${env.sheets.testCases} (${repo.testCases.length} test cases)`,
    ` Workers     : ${env.workers}   Retries: ${env.retries}   Headless: ${env.headless}`,
    '------------------------------------------------------------',
  ];
  // eslint-disable-next-line no-console
  console.log(lines.join('\n'));
}