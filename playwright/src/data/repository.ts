import { EnvConfig, getEnvConfig } from '../config/env';
import { resolveRelativeDate } from '../utils/dates';
import { pick, pickFirst, RawRow, readSheet, splitList } from './excelReader';
import {
  ApplicationRow,
  CaseData,
  DatasetRow,
  RequestItem,
  RoleName,
  TestCaseRow,
  UserRow,
} from './models';

const ROLE_ALIASES: Record<string, RoleName> = {
  manager: 'Manager',
  'app owner': 'App Owner',
  'application owner': 'App Owner',
  security: 'Security',
  'security officer': 'Security',
};

/** "Manager > App Owner > Security" -> ['Manager','App Owner','Security']; "Auto-approve" -> [] */
export function parseApprovalChain(raw: string): RoleName[] {
  return raw
    .split('>')
    .map((s) => ROLE_ALIASES[s.trim().toLowerCase()])
    .filter((r): r is RoleName => !!r);
}

const NO_DATASET = new Set(['', '-', '—', 'n/a', 'na', 'none']);

/**
 * Loads the Excel workbook once and exposes typed, validated access to test cases, datasets,
 * users and applications. The workbook location and sheet names come from the env properties.
 */
export class TestDataRepository {
  readonly testCases: TestCaseRow[];
  private readonly datasets = new Map<string, DatasetRow>();
  private readonly users = new Map<string, UserRow>();
  private readonly applications = new Map<string, ApplicationRow>();

  constructor(private readonly env: EnvConfig) {
    const file = env.testDataFile;
    const sheets = env.sheets;
    console.log('[DATA DEBUG] Excel file:', file);
    console.log('[DATA DEBUG] Dataset sheet:', sheets.datasets);

    this.testCases = readSheet(file, sheets.testCases).map(toTestCase).filter((t) => t.id !== '');
    readSheet(file, sheets.users).map(toUser).forEach((u) => this.users.set(u.username.toLowerCase(), u));
    readSheet(file, sheets.applications).map(toApplication).forEach((a) => this.applications.set(a.name.toLowerCase(), a));
    readSheet(file, sheets.datasets).map(toDataset).forEach((d) => this.datasets.set(d.id.toUpperCase(), d));
  }

  /** One CaseData per dataset referenced by the test case (or one without dataset). Empty if the TC is not in Excel. */
  getCases(tcId: string): CaseData[] {
    const tc = this.testCases.find((t) => t.id.toLowerCase() === tcId.toLowerCase());
    if (!tc) return [];
    const refs = tc.datasetRef
      .split(/[,;|\s]+/)
      .map((r) => r.trim())
      .filter((r) => !NO_DATASET.has(r.toLowerCase()));
    if (refs.length === 0) return [new CaseData(tc)];
    return refs.map((ref) => {
      const dataset = this.datasets.get(ref.toUpperCase());
      if (!dataset) {
        throw new Error(`${tc.id} references dataset "${ref}" which does not exist in sheet "${this.env.sheets.datasets}".`);
      }
      return new CaseData(tc, dataset);
    });
  }

  getUser(username: string): UserRow | undefined {
    return this.users.get(username.toLowerCase());
  }

  requireUser(username: string): UserRow {
    const user = this.getUser(username);
    if (!user) throw new Error(`User "${username}" is not listed in sheet "${this.env.sheets.users}".`);
    return user;
  }

  displayName(username: string): string {
    return this.getUser(username)?.displayName ?? username;
  }

  getApplication(name: string): ApplicationRow | undefined {
    return this.applications.get(name.toLowerCase());
  }

  /** Approver roles (in order) configured for the application in the Excel "Approval Chain" column. */
  approvalChainFor(applicationName: string): RoleName[] {
    return this.getApplication(applicationName)?.approvalChain ?? [];
  }

  /** Distinct approval chain for all items of a dataset (uses the first item's application). */
  approvalChainForDataset(dataset: DatasetRow): RoleName[] {
    return dataset.items.length ? this.approvalChainFor(dataset.items[0].application) : [];
  }
}

function toTestCase(r: RawRow): TestCaseRow {
  return {
    id: pick(r, 'TC ID'),
    category: pick(r, 'Category'),
    scenario: pick(r, 'Scenario'),
    preconditions: pick(r, 'Preconditions'),
    automationSteps: pick(r, 'Playwright Automation Steps'),
    datasetRef: pick(r, 'Dataset Ref'),
    expectedResult: pick(r, 'Expected Result'),
    priority: pick(r, 'Priority'),
    type: pick(r, 'Type'),
    actors: splitList(pick(r, 'Actors'), /,/),
    tags: pick(r, 'Tags').split(/\s+/).filter(Boolean),
  };
}

function toUser(r: RawRow): UserRow {
  return {
    userId: pick(r, 'User ID'),
    username: pick(r, 'Username'),
    displayName: pick(r, 'Display Name'),
    department: pick(r, 'Department'),
    jobTitle: pick(r, 'Job Title'),
    manager: pick(r, 'Manager'),
    managerDisplayName: pick(r, 'Manager DisplayName'),
    identityStatus: pick(r, 'Identity Status'),
    workerType: pick(r, 'Worker Type'),
    credentialKey: pick(r, 'Credential Env Var'),
    purpose: pick(r, 'Purpose'),
  };
}

function toApplication(r: RawRow): ApplicationRow {
  const chainRaw = pick(r, 'Approval Chain');
  return {
    id: pick(r, 'App ID'),
    name: pick(r, 'Application'),
    approvalChainRaw: chainRaw,
    approvalChain: parseApprovalChain(chainRaw),
    appOwner: pickFirst(r, 'App Owner', 'Application Owner', 'Owner'),
    securityApprover: pickFirst(r, 'Security Approver', 'Security Officer', 'Security'),
    sodApplies: /^y/i.test(pick(r, 'SoD Applies')),
    risk: pick(r, 'Risk'),
    entitlements: splitList(pick(r, 'Requestable Entitlements'), /,/),
  };
}

function toDataset(r: RawRow): DatasetRow {
  const id = pick(r, 'Dataset ID');
  const apps = splitList(pick(r, 'Application'));
  const ents = splitList(pick(r, 'Entitlement'));
  let items: RequestItem[];
  if (apps.length === 1) {
    items = ents.map((entitlement) => ({ application: apps[0], entitlement }));
  } else if (apps.length === ents.length) {
    items = apps.map((application, i) => ({ application, entitlement: ents[i] }));
  } else {
    throw new Error(`Dataset ${id}: ${apps.length} application(s) but ${ents.length} entitlement(s) - cannot pair them.`);
  }
  return {
    id,
    requester: pick(r, 'Requester'),
    beneficiary: pick(r, 'Beneficiary') || pick(r, 'Requester'),
    items,
    justification: pick(r, 'Justification'),
    endDate: resolveRelativeDate(pick(r, 'End Date') || undefined),
    expectedOutcome: pick(r, 'Expected Outcome'),
  };
}

let repository: TestDataRepository | undefined;

export function getRepository(): TestDataRepository {
  if (!repository) repository = new TestDataRepository(getEnvConfig());
  return repository;
}
