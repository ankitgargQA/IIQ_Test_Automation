import {
  expect,
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  test as base,
} from '@playwright/test';
import { EnvConfig, getEnvConfig } from '../config/env';
import { meta } from 'reporting-labs';
import { CaseData } from '../data/models';
import { getRepository, TestDataRepository } from '../data/repository';
import { warnOnce } from '../utils/logger';
import { ActorFactory } from './actors';
import { RequestRegistry } from './requestRegistry';

export interface TestFixtures {
  /** The Excel test case + dataset this test was generated from. */
  caseData: CaseData;
  /** Logged-in users, one isolated browser context each: actors.forRole('Manager'), actors.as('jsmith'). */
  actors: ActorFactory;
  /** Tracks created requests and cancels pending ones after the test. */
  requests: RequestRegistry;
  /** Auto fixture: attaches the Excel data used by the test to the report. */
  attachCaseData: void;
    /** Auto fixture: priority / feature / test case / dataset from Excel -> reportingLabs filters and charts. */
  reportMeta: void;
}

export interface WorkerFixtures {
  env: EnvConfig;
  repo: TestDataRepository;
}

export type TestArgs = PlaywrightTestArgs &
  PlaywrightTestOptions &
  PlaywrightWorkerArgs &
  PlaywrightWorkerOptions &
  TestFixtures &
  WorkerFixtures;

  /** Excel "Priority" (High / Medium / Low, or already P0-P4) -> reportingLabs priority. */
function toPriority(value: string): string | undefined {
  const v = value.trim();
  if (/^P[0-4]$/i.test(v)) return v.toUpperCase();
  return { high: 'P1', medium: 'P2', low: 'P3' }[v.toLowerCase()];
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  env: [async ({}, use) => { await use(getEnvConfig()); }, { scope: 'worker' }],
  repo: [async ({}, use) => { await use(getRepository()); }, { scope: 'worker' }],

  // resolved from the TC / Dataset annotations that cases() adds to every generated test
  caseData: async ({ repo }, use, testInfo) => {
    const annotation = (type: string) => testInfo.annotations.find((a) => a.type === type)?.description;
    const tcId = annotation('TC');
    const datasetId = annotation('Dataset') ?? '-';
    const match = tcId ? repo.getCases(tcId).find((c) => (c.dataset?.id ?? '-') === datasetId) : undefined;
    await use(match as CaseData); // undefined for tests that are not Excel driven
  },

  actors: async ({ browser, env, repo, caseData }, use, testInfo) => {
    const factory = new ActorFactory({ browser, env, repo, caseData, testInfo });
    await use(factory);
    await factory.dispose();
  },

  // depends on `actors`, so its teardown (cancel pending requests) runs BEFORE the browser contexts close
  requests: [
    async ({ actors, env }, use) => {
      const registry = new RequestRegistry();
      await use(registry);
      if (env.cancelPendingAfterTest) await registry.cleanup(actors);
    },
    { auto: true },
  ],

    reportMeta: [
    async ({ caseData }, use) => {
      if (caseData) {
        meta({
          priority: toPriority(caseData.tc.priority),
          feature: caseData.tc.category,
          testCase: caseData.tc.id,
          dataset: caseData.dataset?.id ?? '-',
          type: caseData.tc.type,
        });
      }
      await use();
    },
    { auto: true },
  ],
  
  attachCaseData: [
    async ({ caseData }, use, testInfo) => {
      if (caseData) {
        await testInfo.attach('excel-test-data.json', {
          body: JSON.stringify({ testCase: caseData.tc, dataset: caseData.dataset }, null, 2),
          contentType: 'application/json',
        });
      }
      await use();
    },
    { auto: true },
  ],
});

export { expect };

export interface CaseDef {
  id: string;
  /** "AR-001 | Scenario [DS01]" - unique per test case + dataset */
  name: string;
  /** Pass as the 2nd argument of test(): Excel tags + report annotations. */
  details: { tag: string[]; annotation: { type: string; description: string }[] };
}

/**
 * Returns one CaseDef per dataset of an Excel test case; use it to register tests in the spec file:
 *
 *   for (const c of cases('AR-001')) test(c.name, c.details, async ({ actors, caseData }) => { ... });
 *
 *  - TC not in the Excel sheet            -> empty list (nothing is registered; the sheet controls what runs)
 *  - several datasets in "Dataset Ref"    -> one test per dataset (data-driven)
 *  - Excel tags / priority / expected result become Playwright tags and report annotations
 */
export function cases(tcId: string): CaseDef[] {
  const found = getRepository().getCases(tcId);
  if (found.length === 0) {
    warnOnce(`${tcId} is implemented in code but not present in the Excel test case sheet - not executed.`);
  }
  return found.map((c) => ({
    id: c.tc.id,
    name: `${c.tc.id} | ${c.testName}`,
    details: {
      tag: c.tc.tags,
      annotation: [
        { type: 'TC', description: c.tc.id },
        { type: 'Category', description: c.tc.category },
        { type: 'Priority', description: c.tc.priority },
        { type: 'Dataset', description: c.dataset?.id ?? '-' },
        { type: 'Expected Result', description: c.tc.expectedResult },
      ],
    },
  }));
}
