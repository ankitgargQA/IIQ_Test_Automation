import { getEnvConfig } from '../config/env';
import { pick, readSheet, RawRow } from './excelReader';
import { ApiCompletionStatus, ApiDatasetRow, ApiOperation } from './apiModels';

/**
 * SailPoint IdentityIQ - API Test Data Repository
 *
 * [EXISTING - REUSED] Reads the same master workbook using getEnvConfig(),
 * readSheet() and pick() from the existing framework.
 * [FRIEND - ADAPTED] Supports task name, status and workflow inputs needed
 * by the task runner, but does not duplicate its execution logic.
 * [NEW - FRAMEWORK] Maps and validates the API-only dataset sheet.
 *
 * Existing repository.ts, models.ts and request/provisioning flows are untouched.
 */
const API_SHEET = 'Test Data - API';
const OPERATIONS: ApiOperation[] = ['RunTask', 'GetSchema', 'GetIdentity'];
const STATUSES: ApiCompletionStatus[] = [
  'Success', 'Warning', 'Error', 'Terminated', 'TempError',
];

function optionalPositiveNumber(value: string, column: string, id: string): number | undefined {
  if (!value) return undefined; // [NEW - FRAMEWORK] Service uses environment default.
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`API dataset "${id}": "${column}" must be a positive integer.`);
  }
  return parsed;
}

function parseExtraInputs(value: string, id: string): Record<string, string> | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`API dataset "${id}": Extra Inputs (JSON) is not valid JSON.`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !Object.values(parsed).every((item) => typeof item === 'string')) {
    throw new Error(`API dataset "${id}": Extra Inputs (JSON) must be an object with string values.`);
  }
  return parsed as Record<string, string>;
}

/** [NEW - FRAMEWORK] Convert a row into the existing API-specific model. */
function toApiDataset(row: RawRow): ApiDatasetRow {
  const datasetId = pick(row, 'API Dataset ID');
  const operationText = pick(row, 'Operation');
  if (!datasetId) throw new Error('Test Data - API contains a row without API Dataset ID.');
  if (!OPERATIONS.includes(operationText as ApiOperation)) {
    throw new Error(`API dataset "${datasetId}": unsupported Operation "${operationText}".`);
  }
  const operation = operationText as ApiOperation;
  const taskName = pick(row, 'Task Name');
  if (operation === 'RunTask' && !taskName) {
    throw new Error(`API dataset "${datasetId}": Task Name is required for RunTask.`);
  }
  const statusText = pick(row, 'Expected Status');
  if (statusText && !STATUSES.includes(statusText as ApiCompletionStatus)) {
    throw new Error(`API dataset "${datasetId}": unsupported Expected Status "${statusText}".`);
  }

  return {
    datasetId,
    operation,
    taskName: taskName || undefined,
    resourceId: pick(row, 'Resource ID') || undefined,
    attributeName: pick(row, 'Attribute Name') || undefined,
    expectedValue: pick(row, 'Expected Value') || undefined,
    expectedStatus: statusText ? statusText as ApiCompletionStatus : undefined,
    timeoutMs: optionalPositiveNumber(pick(row, 'Timeout (ms)'), 'Timeout (ms)', datasetId),
    pollIntervalMs: optionalPositiveNumber(pick(row, 'Poll Interval (ms)'), 'Poll Interval (ms)', datasetId),
    workflowName: pick(row, 'Workflow Name') || undefined,
    extraInputs: parseExtraInputs(pick(row, 'Extra Inputs (JSON)'), datasetId),
    notes: pick(row, 'Notes') || undefined,
  };
}

export class ApiRepository {
  private readonly datasets = new Map<string, ApiDatasetRow>();

  constructor() {
    // [EXISTING - REUSED] Workbook location is environment-driven.
    const env = getEnvConfig();
    const rows = readSheet(env.testDataFile, API_SHEET);
    for (const row of rows) {
      const data = toApiDataset(row);
      const key = data.datasetId.toUpperCase();
      if (this.datasets.has(key)) {
        throw new Error(`Duplicate API Dataset ID "${data.datasetId}" in "${API_SHEET}".`);
      }
      this.datasets.set(key, data);
    }
  }

  /** [NEW - FRAMEWORK] Optional lookup by dataset ID. */
  getDataset(datasetId: string): ApiDatasetRow | undefined {
    return this.datasets.get(datasetId.trim().toUpperCase());
  }

  /** [NEW - FRAMEWORK] Required lookup with an actionable error. */
  requireDataset(datasetId: string): ApiDatasetRow {
    const dataset = this.getDataset(datasetId);
    if (!dataset) throw new Error(`API dataset "${datasetId}" not found in "${API_SHEET}".`);
    return dataset;
  }
}

let apiRepository: ApiRepository | undefined;

/** [EXISTING - REUSED] Mirrors the existing repository's lazy singleton pattern. */
export function getApiRepository(): ApiRepository {
  if (!apiRepository) apiRepository = new ApiRepository();
  return apiRepository;
}
