import { expect } from '@playwright/test';
import { BasePage } from './BasePage';

export class ManageMyAccessPage extends BasePage {
  async open(): Promise<void> {
    await this.step('Open Manage My Access', () => this.goto('myAccess'));
  }

  /** Polls with page reloads because aggregation/refresh can lag behind provisioning. */
  async expectEntitlement(application: string, entitlement: string, timeout = this.env.timeouts.expect * 4): Promise<void> {
    await this.step(`Verify ${application} / ${entitlement} is listed in My Access`, async () => {
      await expect
        .poll(async () => {
          await this.open();
          return this.page
            .getByTestId('access-item')
            .filter({ hasText: application })
            .filter({ hasText: entitlement })
            .count();
        }, { timeout, intervals: [this.env.timeouts.pollInterval] })
        .toBeGreaterThan(0);
    });
  }
}
