import { expect, Locator } from '@playwright/test';
import { PROVISIONING_TASKS } from '../constants';
import { escapeRegExp } from '../utils/text';
import { BasePage } from './BasePage';

export type TaskExecutionResult = {
    taskName: string;
    resultName: string;
    dateCompleted: string;
    result: string;
    rawText: string;
};

export class TaskPage extends BasePage {
    // ---------------------------------------------------------------------------
    // Locators
    // ---------------------------------------------------------------------------

    /**
     * Search box displayed on the Tasks and Task Results tabs.
     *
     * The first textbox is used because the screenshots do not show an
     * accessible label or placeholder on the Task Results search box.
     */
    private get taskSearchBox(): Locator {
        return this.page.getByPlaceholder('Search by Task Name');
    }

    private get taskResultsTab(): Locator {
        return this.page
            .getByRole('tab', { name: /^Task Results$/i })
            .or(this.page.getByText('Task Results', { exact: true }))
            .first();
    }

    private get saveAndExecuteButton(): Locator {
        return this.page
            .getByRole('button', { name: /^Save and Execute$/i })
            .or(this.page.getByText('Save and Execute', { exact: true }))
            .first();
    }

    private get executionConfirmation(): Locator {
        return this.page.getByText(
            /has been executed in the background/i,
        );
    }

    private get confirmationOkButton(): Locator {
        return this.page
            .getByRole('button', { name: /^OK$/i })
            .or(this.page.getByText('OK', { exact: true }))
            .first();
    }

    /**
     * Finds an exact task name in the Tasks list.
     */
    private taskLink(taskName: string): Locator {
        return this.page
            .getByText(taskName, { exact: false })
            .first();
    }

    /**
     * Returns rows from Task Results containing the requested task name.
     *
     * The latest result is expected to appear as the first matching row,
     * based on the Task Results page shown in the screenshots.
     */
    private taskResultRows(taskName: string): Locator {
        return this.page
            .locator('tr')
            .filter({
                hasText: new RegExp(
                    `^\\s*${escapeRegExp(taskName)}(?:\\s|$)`,
                    'i',
                ),
            });
    }

    // ---------------------------------------------------------------------------
    // Navigation
    // ---------------------------------------------------------------------------

    /**
     * Opens Setup > Tasks.
     */
    async open(): Promise<void> {
        await this.step('Open Setup > Tasks', async () => {

            await this.page
                .getByRole('menuitem', {
                    name: /Setup menu\. Press ENTER or/i,
                })
                .click();

            await this.page
                .getByRole('menuitem', {
                    name: 'Tasks',
                })
                .click();

            await expect(
                this.page.getByPlaceholder('Search by Task Name'),
                'Search by Task Name should be visible',
            ).toBeVisible();

            await this.waitForIdle();
        });
    }

    /**
     * Opens the Tasks tab when the user is currently on Task Results.
     */
    async openTasksTab(): Promise<void> {
        await this.step('Open Tasks tab', async () => {
            const tasksTab = this.page
                .getByRole('tab', { name: /^Tasks$/i })
                .or(this.page.getByText('Tasks', { exact: true }))
                .first();

            await tasksTab.click();

            await expect(
                this.taskSearchBox,
                'Task search box should be visible',
            ).toBeVisible();

            await this.waitForIdle();
        });
    }

    /**
     * Opens the Task Results tab.
     */
    async openTaskResults(): Promise<void> {
        await this.step('Open Task Results', async () => {

            const taskResultsButton =
                this.page.getByRole('button', {
                    name: 'Task Results',
                    exact: true,
                });

            await expect(
                taskResultsButton,
                'Task Results button should be visible',
            ).toBeVisible();

            await taskResultsButton.click();

            console.log('[TASK DEBUG] Task Results clicked');

            const resultSearch =
                this.page.getByPlaceholder('Search by Result Name');

            await expect(
                resultSearch,
                'Search by Result Name should be visible',
            ).toBeVisible();

            console.log('[TASK DEBUG] Task Results page opened');

            await this.waitForIdle();
        });
    }

    // ---------------------------------------------------------------------------
    // Task execution
    // ---------------------------------------------------------------------------

    /**
     * Searches for a task on the Tasks tab.
     */
    async searchTask(taskName: string): Promise<void> {
        await this.step(`Search task "${taskName}"`, async () => {

            const searchBox =
                this.page.getByPlaceholder('Search by Task Name');

            await expect(
                searchBox,
                'Search by Task Name should be visible',
            ).toBeVisible();

            await searchBox.click();

            console.log('[TASK DEBUG] Search box clicked');

            await this.page.keyboard.press('Control+A');

            await this.page.keyboard.type(taskName, {
                delay: 50,
            });

            console.log(
                `[TASK DEBUG] Typed task name: "${taskName}"`,
            );

            // Enter triggers the SailPoint task search
            await this.page.keyboard.press('Enter');

            console.log('[TASK DEBUG] Enter pressed');

            await this.page.waitForTimeout(2000);
            await this.waitForIdle();

            const task = this.page
                .getByText(taskName, { exact: false })
                .first();

            await expect(
                task,
                `Task "${taskName}" should appear after search`,
            ).toBeVisible();

            console.log(
                `[TASK DEBUG] Task found: "${taskName}"`,
            );
        });
    }

    /**
     * Opens a task from the Tasks search results.
     */
    async openTask(taskName: string): Promise<void> {
        await this.step(`Open task "${taskName}"`, async () => {

            const task = this.page
                .getByText(taskName, { exact: false })
                .first();

            await expect(
                task,
                `Task "${taskName}" should be visible before opening`,
            ).toBeVisible();

            console.log(
                `[TASK DEBUG] Clicking task "${taskName}"`,
            );

            await task.click();

            console.log('[TASK DEBUG] Task clicked');

            await expect(
                this.saveAndExecuteButton,
                `"Save and Execute" should be visible for task "${taskName}"`,
            ).toBeVisible();

            console.log(
                '[TASK DEBUG] Task page opened and Save and Execute is visible',
            );

            await this.waitForIdle();
        });
    }

    /**
     * Clicks Save and Execute and confirms that SailPoint accepted the task
     * for background execution.
     *
     * This confirmation means that the task started. It does not mean that
     * the task completed successfully.
     */
    async saveAndExecute(taskName: string): Promise<void> {
        await this.step(`Save and execute task "${taskName}"`, async () => {

            const saveAndExecuteButton =
                this.page.getByRole('button', {
                    name: 'Save and Execute',
                    exact: true,
                });

            await expect(
                saveAndExecuteButton,
                `"Save and Execute" should be visible for "${taskName}"`,
            ).toBeVisible();

            console.log(
                `[TASK DEBUG] Save and Execute visible for "${taskName}"`,
            );

            await saveAndExecuteButton.click();

            console.log('[TASK DEBUG] Save and Execute clicked');

            // Confirmation popup
            const okButton =
                this.page.getByRole('button', {
                    name: 'OK',
                    exact: true,
                });

            await expect(
                okButton,
                'OK button should appear after starting the task',
            ).toBeVisible();

            console.log('[TASK DEBUG] Confirmation dialog appeared');

            await okButton.click();

            console.log('[TASK DEBUG] OK clicked');
        });
    }

    /**
     * Searches for a task on the Task Results tab.
     */
    async searchTaskResult(taskName: string): Promise<void> {
        await this.step(
            `Search Task Results for "${taskName}"`,
            async () => {

                const searchBox =
                    this.page.getByPlaceholder('Search by Result Name');

                await expect(
                    searchBox,
                    'Search by Result Name should be visible',
                ).toBeVisible();

                await searchBox.click();

                await this.page.keyboard.press('Control+A');

                await this.page.keyboard.type(taskName, {
                    delay: 50,
                });

                console.log(
                    `[TASK DEBUG] Typed result name: "${taskName}"`,
                );

                await this.page.keyboard.press('Enter');

                console.log(
                    '[TASK DEBUG] Enter pressed on Task Results',
                );

                await this.page.waitForTimeout(2000);
                await this.waitForIdle();
            },
        );
    }

    /**
     * Reads the first matching row from Task Results.
     *
     * Based on the screenshots, the first matching result is the latest
     * execution. The returned raw text is saved for diagnostic messages.
     */
    private async getLatestTaskResult(
        taskName: string,
    ): Promise<TaskExecutionResult | null> {
        const row = this.taskResultRows(taskName).first();

        if ((await row.count()) === 0) {
            return null;
        }

        const cells = row.locator('td');
        const cellCount = await cells.count();

        if (cellCount < 3) {
            return null;
        }

        const resultName = (await cells.nth(0).innerText()).trim();
        const dateCompleted = (await cells.nth(1).innerText()).trim();
        const result = (await cells.nth(2).innerText()).trim();
        const rawText = (await row.innerText()).trim();

        return {
            taskName,
            resultName,
            dateCompleted,
            result,
            rawText,
        };
    }

    /**
     * Waits until the latest matching Task Result becomes Success.
     */
    async waitForTaskCompletion(
        taskName: string,
        allowFailure = false,
        timeout = this.env.timeouts.provisioning,
    ): Promise<void> {

        await this.step(
            `Wait for task "${taskName}" to complete`,
            async () => {

                let attempt = 0;

                await expect
                    .poll(
                        async () => {

                            attempt++;

                            console.log(
                                `[TASK DEBUG] Checking "${taskName}" - attempt ${attempt}`,
                            );

                            // Press Enter to refresh the existing Task Results search.
                            await this.page.keyboard.press('Enter');

                            await this.page.waitForTimeout(1500);

                            const bodyText =
                                await this.page.locator('body').innerText();

                            const lines = bodyText
                                .split(/\r?\n/)
                                .map((line) => line.trim())
                                .filter(Boolean);

                            // Newest execution is displayed first.
                            const taskIndex = lines.findIndex(
                                (line) =>
                                    line
                                        .toLowerCase()
                                        .includes(taskName.toLowerCase()),
                            );

                            if (taskIndex === -1) {
                                console.log(
                                    `[TASK DEBUG] "${taskName}" result not found`,
                                );

                                return 'NOT_FOUND';
                            }

                            const latestLines =
                                lines.slice(taskIndex, taskIndex + 6);

                            const latestText =
                                latestLines.join(' ');

                            console.log(
                                `[TASK DEBUG] Latest "${taskName}" execution: ${latestText}`,
                            );

                            // Still running
                            if (/Pending/i.test(latestText)) {
                                return 'PENDING';
                            }

                            // Normal successful completion
                            if (/\bSuccess\b/i.test(latestText)) {
                                return 'SUCCESS';
                            }

                            // Task finished, but SailPoint reported Fail
                            if (/\bFail\b|\bFailed\b|\bFailure\b/i.test(latestText)) {

                                if (allowFailure) {
                                    console.warn(
                                        `[TASK WARNING] "${taskName}" completed with Fail. ` +
                                        `Continuing because this task processes multiple requests. ` +
                                        `The tested request will be validated separately.`,
                                    );

                                    return 'ALLOWED_FAILURE';
                                }

                                throw new Error(
                                    `Task "${taskName}" failed. ` +
                                    `Latest execution: ${latestText}`,
                                );
                            }

                            // Other terminal failures should still fail automation
                            if (
                                /Terminated|Cancelled|Canceled|Error/i.test(
                                    latestText,
                                )
                            ) {
                                throw new Error(
                                    `Task "${taskName}" ended abnormally. ` +
                                    `Latest execution: ${latestText}`,
                                );
                            }

                            return 'UNKNOWN';
                        },
                        {
                            timeout,
                            intervals: [
                                this.env.timeouts.pollInterval,
                            ],
                            message:
                                `Waiting for task "${taskName}" to finish`,
                        },
                    )
                    .toMatch(/^(SUCCESS|ALLOWED_FAILURE)$/);

                console.log(
                    `[TASK DEBUG] "${taskName}" finished`,
                );
            },
        );
    }

    /**
     * Executes one task and waits for its result to become Success.
     */
    async executeAndWait(
        taskName: string,
        timeout = this.env.timeouts.provisioning,
    ): Promise<void> {
        await this.step(
            `Execute task "${taskName}" and wait for completion`,
            async () => {

                await this.open();
                await this.searchTask(taskName);
                await this.openTask(taskName);
                await this.saveAndExecute(taskName);

                await this.openTaskResults();
                await this.searchTaskResult(taskName);

                await this.waitForTaskCompletion(
                    taskName,
                    false,
                    timeout,
                );
            },
        );
    }
    async debugTaskResult(): Promise<void> {
        await this.step('Debug Task Result row', async () => {

            const bodyText =
                await this.page.locator('body').innerText();

            console.log(
                '\n[TASK RESULT DEBUG]\n' +
                bodyText +
                '\n[END TASK RESULT DEBUG]\n',
            );
        });
    }

    /**
     * Runs all provisioning maintenance tasks sequentially.
     *
     * The next task starts only after the previous task has returned Success.
     */
    async runProvisioningMaintenanceTasks(): Promise<void> {

        await this.step(
            'Run provisioning maintenance tasks sequentially',
            async () => {

                for (const taskName of PROVISIONING_TASKS) {

                    console.log(
                        `[TASK] Starting "${taskName}"`,
                    );

                    await this.open();

                    await this.searchTask(taskName);

                    await this.openTask(taskName);

                    await this.saveAndExecute(taskName);

                    await this.openTaskResults();

                    await this.searchTaskResult(taskName);

                    const allowFailure =
                        taskName === 'Perform Identity Request Maintenance';

                    await this.waitForTaskCompletion(
                        taskName,
                        allowFailure,
                    );

                    console.log(
                        `[TASK] Finished "${taskName}"`,
                    );
                }

                console.log(
                    '[TASK] All provisioning maintenance tasks finished',
                );
            },
        );
    }
}