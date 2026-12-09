import { test, expect } from '@playwright/test';
import { getApiRepository } from '../../src/data/apiRepository';
import { IIQApiClient } from '../../src/api/iiqApiClient';
import { TaskService } from '../../src/api/services/taskService';

/**
 * ============================================================
 * SailPoint IdentityIQ - Excel Driven Task Execution
 * ============================================================
 *
 * [EXISTING - REUSED]
 * Existing Playwright test runner and reporting.
 *
 * [EXISTING - REUSED]
 * Existing Excel reader through API repository.
 *
 * [FRIEND - ADAPTED]
 * Task execution and completion-status validation.
 *
 * [NEW - FRAMEWORK]
 * Integrates Excel, reusable API client and TaskService.
 * ============================================================
 */

test('API-002 - Execute IdentityIQ task from Excel', async () => {

  test.setTimeout(7 * 60_000);

  // [EXISTING - REUSED]
  // Retrieve task configuration from the master Excel workbook.
  const dataset = getApiRepository().requireDataset('API-DS01');

  expect(dataset.operation).toBe('RunTask');

  const taskName = dataset.taskName;

  expect(taskName?.trim()).toBeTruthy();

  // [NEW - FRAMEWORK]
  // Initialize our reusable authenticated API client.
  const iiq = await IIQApiClient.create();

  try {

    // [NEW - FRAMEWORK]
    // Use the task service instead of duplicating API logic.
    const taskService = new TaskService(iiq);

    const result = await test.step(
      `Execute IdentityIQ task: ${taskName}`,
      async () => {

        return taskService.runTask(taskName!, {
          timeoutMs: dataset.timeoutMs,
          pollIntervalMs: dataset.pollIntervalMs,
          workflowName: dataset.workflowName,
          extraInputs: dataset.extraInputs,
          allowedStatuses: [
            dataset.expectedStatus ?? 'Success'
          ]
        });

      }
    );

    expect(result).toBeDefined();
    expect(result?.completed).toBeTruthy();

    console.log('Task Name:', taskName);
    console.log('Task Result ID:', result?.id);
    console.log('Completion Status:', result?.completionStatus);
    console.log('Completed At:', result?.completed);

  } finally {

    // [FRIEND - ADAPTED]
    // Release API resources.
    await iiq.dispose();

  }

});