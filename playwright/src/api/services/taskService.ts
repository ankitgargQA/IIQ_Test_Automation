import { IIQApiClient } from '../iiqApiClient';
import { getEnvConfig } from '../../config/env';

/**
 * SailPoint IdentityIQ - Task Execution Service
 *
 * [EXISTING - REUSED] Uses the framework's selected environment configuration.
 * [FRIEND - ADAPTED] Launches the workflow, polls TaskResults and checks status.
 * [NEW - FRAMEWORK] Correlates each task to the exact taskResultId emitted
 * by the updated "Run Task Via API" workflow.
 *
 * No changes to the existing request/provisioning flows are required.
 */
const LAUNCHED_WORKFLOW_SCHEMA =
  'urn:ietf:params:scim:schemas:sailpoint:1.0:LaunchedWorkflow';

export type CompletionStatus =
  | 'Success'
  | 'Warning'
  | 'Error'
  | 'Terminated'
  | 'TempError';

export interface TaskResult {
  id: string;
  name: string;
  type?: string;
  launched?: string;
  completed?: string;
  completionStatus?: CompletionStatus;
  messages?: Array<{
    type?: string;
    message?: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface RunTaskOptions {
  extraInputs?: Record<string, string>;
  waitForCompletion?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
  allowedStatuses?: CompletionStatus[];
  workflowName?: string;
}

interface TaskResultsResponse {
  Resources?: TaskResult[];
  totalResults?: number;
  startIndex?: number;
  itemsPerPage?: number;
}

interface WorkflowLaunchResponse {
  id?: string;
  [LAUNCHED_WORKFLOW_SCHEMA]?: {
    output?: Array<{ key?: string; value?: string }>;
  };
}

export class TaskService {
  constructor(private readonly api: IIQApiClient) {}

  /**
   * [FRIEND - ADAPTED] Launch a named task through the custom workflow.
   * [EXISTING - REUSED] Defaults come from the existing environment config.
   * [NEW - FRAMEWORK] Poll only the exact result ID returned by the workflow.
   */
  async runTask(
    taskName: string,
    options: RunTaskOptions = {}
  ): Promise<TaskResult | undefined> {
    const env = getEnvConfig();
    const {
      extraInputs = {},
      waitForCompletion = true,
      timeoutMs = env.getNumber('iiq.api.taskTimeout', 300_000),
      pollIntervalMs = env.getNumber('iiq.api.pollInterval', 3_000),
      allowedStatuses = ['Success'],
      workflowName = 'Run Task Via API',
    } = options;

    if (!taskName.trim()) throw new Error('Task name cannot be empty.');
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 ||
        !Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
      throw new Error('Task timeout and polling interval must be positive finite numbers.');
    }

    // [FRIEND - ADAPTED] Existing workflow launch and input format.
    const launchResponse = await this.launchWorkflow(workflowName, {
      ...extraInputs,
      taskName,
    }) as WorkflowLaunchResponse;

    // [NEW - FRAMEWORK] Read the exact task result ID from the SCIM workflow output.
    const taskResultId = launchResponse[LAUNCHED_WORKFLOW_SCHEMA]?.output
      ?.find((item) => item.key === 'taskResultId')?.value?.trim();

    if (!taskResultId) {
      throw new Error(
        `Workflow "${workflowName}" launched but did not return taskResultId. ` +
        'The task may already be running; do not automatically retry the launch.'
      );
    }

    console.log('Workflow Execution ID:', launchResponse.id ?? 'not supplied');
    console.log('Task Result ID:', taskResultId);

    if (!waitForCompletion) return undefined;

    const result = await this.waitForTaskResultById(
      taskResultId,
      taskName,
      timeoutMs,
      pollIntervalMs
    );
    this.assertStatus(result, allowedStatuses);
    return result;
  }

  /**
   * [FRIEND - ADAPTED] SCIM workflow launch payload.
   * [NEW - FRAMEWORK] Uses the shared authenticated API client.
   */
  async launchWorkflow(
    workflowName: string,
    inputs: Record<string, string>
  ): Promise<unknown> {
    const body = {
      schemas: [LAUNCHED_WORKFLOW_SCHEMA],
      [LAUNCHED_WORKFLOW_SCHEMA]: {
        workflowName,
        input: Object.entries(inputs).map(([key, value]) => ({ key, value })),
      },
    };
    return this.api.post('/LaunchedWorkflows', body);
  }

  /**
   * [FRIEND - ADAPTED] Query task results by name, as verified in IdentityIQ 9.0.
   * [NEW - FRAMEWORK] Request all matching results up to the configured SCIM
   * limit, so we can select by exact ID rather than by latest timestamp.
   */
  async getTaskResults(taskName: string): Promise<TaskResult[]> {
    const escaped = taskName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const pageSize = 1000; // Advertised maxResults from local ServiceProviderConfig.
    const results: TaskResult[] = [];
    let startIndex = 1;

    while (true) {
      const response = await this.api.get<TaskResultsResponse>(
        '/TaskResults',
        { filter: `name eq "${escaped}"`, startIndex, count: pageSize }
      );
      const page = response.Resources ?? [];
      results.push(...page);
      if (page.length === 0 ||
          (response.totalResults !== undefined && results.length >= response.totalResults) ||
          page.length < pageSize) {
        return results;
      }
      startIndex += page.length;
    }
  }

  /**
   * [NEW - FRAMEWORK] Match the workflow's exact result ID within the proven
   * name-filtered collection endpoint. Direct GET /TaskResults/{id} returned
   * HTTP 404 locally; filtering by ID is not yet verified either.
   */
  async getTaskResultById(
    taskResultId: string,
    taskName: string
  ): Promise<TaskResult | undefined> {
    const results = await this.getTaskResults(taskName);
    return results.find((result) => result.id === taskResultId);
  }

  /** [NEW - FRAMEWORK] Wait for only the execution returned by the workflow. */
  async waitForTaskResultById(
    taskResultId: string,
    taskName: string,
    timeoutMs: number,
    pollIntervalMs: number
  ): Promise<TaskResult> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const result = await this.getTaskResultById(taskResultId, taskName);
      if (result?.completed) return result;
      await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    throw new Error(
      `Task "${taskName}" (result ID ${taskResultId}) did not complete within ` +
      `${timeoutMs / 1000} seconds.`
    );
  }

  /**
   * [FRIEND - ADAPTED] Kept for compatibility with existing callers.
   * This timestamp-based method is NOT used by runTask() anymore.
   */
  async waitForTaskResult(
    taskName: string,
    launchedAfter: number,
    timeoutMs: number,
    pollIntervalMs: number
  ): Promise<TaskResult> {
    const deadline = Date.now() + timeoutMs;
    let latest: TaskResult | undefined;
    while (Date.now() < deadline) {
      const results = await this.getTaskResults(taskName);
      latest = results
        .filter((result) => result.launched &&
          Number.isFinite(Date.parse(result.launched)) &&
          Date.parse(result.launched) >= launchedAfter)
        .sort((a, b) => Date.parse(b.launched!) - Date.parse(a.launched!))[0];
      if (latest?.completed) return latest;
      await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    throw new Error(
      `Task "${taskName}" did not complete within ${timeoutMs / 1000} seconds. ` +
      `Last result ID: ${latest?.id ?? 'none'}`
    );
  }

  /**
   * [FRIEND - ADAPTED] Completion status validation.
   * [NEW - FRAMEWORK] Missing status or error messages cannot silently pass.
   */
  private assertStatus(result: TaskResult, allowedStatuses: CompletionStatus[]): void {
    const hasErrorMessage = result.messages?.some(
      (message) => message.type?.toLowerCase() === 'error'
    );
    const status = result.completionStatus;
    if (!status || hasErrorMessage || !allowedStatuses.includes(status)) {
      throw new Error(
        `Task "${result.name}" failed validation. ` +
        `Completion status: "${status ?? 'Unknown'}". ` +
        `Error message present: ${!!hasErrorMessage}`
      );
    }
  }
}
