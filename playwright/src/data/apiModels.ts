/**
 * ============================================================
 * SailPoint IdentityIQ - API Test Data Models
 * ============================================================
 *
 * [EXISTING - REUSED]
 * Follows the existing framework's typed data model pattern.
 *
 * [NEW - FRAMEWORK]
 * Defines API-specific test data without modifying models.ts.
 *
 * [FRIEND - ADAPTED]
 * Supports task execution parameters from IIQTaskRunner.
 * ============================================================
 */

export type ApiOperation =
  | 'RunTask'
  | 'GetSchema'
  | 'GetIdentity';

export type ApiCompletionStatus =
  | 'Success'
  | 'Warning'
  | 'Error'
  | 'Terminated'
  | 'TempError';

export interface ApiDatasetRow {

  datasetId: string;

  operation: ApiOperation;

  taskName?: string;

  resourceId?: string;

  attributeName?: string;

  expectedValue?: string;

  expectedStatus?: ApiCompletionStatus;

  timeoutMs?: number;

  pollIntervalMs?: number;

  workflowName?: string;

  extraInputs?: Record<string, string>;

  notes?: string;
}