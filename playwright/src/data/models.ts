export type RoleName = 'Requester' | 'Manager' | 'App Owner' | 'Security' | 'Delegate';

export interface RequestItem {
  application: string;
  entitlement: string;
}

/** One row of the "Test Cases_P1" sheet. */
export interface TestCaseRow {
  id: string;
  category: string;
  scenario: string;
  preconditions: string;
  automationSteps: string;
  datasetRef: string;
  expectedResult: string;
  priority: string;
  type: string;
  actors: string[];
  tags: string[];
}

/** One row of the "Test Data - Request Datasets" sheet. */
export interface DatasetRow {
  id: string;
  requester: string;
  beneficiary: string;
  items: RequestItem[];
  justification: string;
  /** Resolved date (YYYY-MM-DD) – "T+1" in Excel becomes tomorrow. */
  endDate?: string;
  expectedOutcome: string;
}

/** One row of the "Test Data - Users" sheet. */
export interface UserRow {
  userId: string;
  username: string;
  displayName: string;
  department: string;
  jobTitle: string;
  manager: string;
  managerDisplayName: string;
  identityStatus: string;
  workerType: string;
  credentialKey: string;
  purpose: string;
}

/** One row of the "Test Data - Applications" sheet. */
export interface ApplicationRow {
  id: string;
  name: string;
  /** Raw text, e.g. "Manager > App Owner" or "Auto-approve". */
  approvalChainRaw: string;
  /** Parsed approver roles in order. Empty for auto-approve / not requestable. */
  approvalChain: RoleName[];
  sodApplies: boolean;
  risk: string;
  entitlements: string[];
  /** Username of the application owner (approver) - "App Owner" column. '' = fall back to role.appOwner. */
  appOwner: string;
  /** Username of the security approver for this application - "Security Approver" column. '' = fall back to role.security. */
  securityApprover: string;
}

/** A test case combined with ONE of its datasets – the unit that becomes a Playwright test. */
export class CaseData {
  constructor(public readonly tc: TestCaseRow, public readonly dataset?: DatasetRow) {}

  /** Dataset that must exist for this test case (throws a clear error otherwise). */
  get ds(): DatasetRow {
    if (!this.dataset) {
      throw new Error(`${this.tc.id} has no dataset in the Excel "Dataset Ref" column but the test requires one.`);
    }
    return this.dataset;
  }

  get testName(): string {
    return this.dataset ? `${this.tc.scenario} [${this.dataset.id}]` : this.tc.scenario;
  }
}
