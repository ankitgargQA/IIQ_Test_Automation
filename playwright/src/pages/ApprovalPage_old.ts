import { expect, Locator } from '@playwright/test';
import { BasePage } from './BasePage';

export class ApprovalsPage extends BasePage {
  // ---- locators (DUMMY) ----
  private workItem(requestId: string): Locator {
    return this.page.getByTestId('approval-item').filter({ hasText: requestId });
  }
  private get commentBox() { return this.page.getByLabel(/comment/i); }
  private get approveButton() { return this.page.getByRole('button', { name: /^approve/i }); }
  private get rejectButton() { return this.page.getByRole('button', { name: /^reject/i }); }
  private get confirmButton() { return this.page.getByRole('button', { name: /confirm|submit decision/i }); }
  private get detailLineItems() { return this.page.getByTestId('approval-line-item'); }

  private lineItem(entitlement: string): Locator {
    return this.detailLineItems.filter({ hasText: entitlement });
  }

  async open(): Promise<void> {
    await this.step('Open Approvals', () => this.goto('approvals'));
  }

  async expectPending(requestId: string): Promise<void> {
    await this.step(`Verify request ${requestId} is waiting for my approval`, async () => {
      await expect
        .poll(async () => {
          await this.open();
          return this.workItem(requestId).count();
        }, { timeout: this.env.timeouts.expect * 2, intervals: [this.env.timeouts.pollInterval] })
        .toBeGreaterThan(0);
    });
  }

  async expectNotPending(requestId: string): Promise<void> {
    await this.step(`Verify request ${requestId} is NOT in my approvals`, async () => {
      await expect(this.workItem(requestId)).toHaveCount(0);
    });
  }

  async openItem(requestId: string): Promise<void> {
    await this.workItem(requestId).click();
    await this.waitForIdle();
  }

  /** Approves or rejects the whole work item. */
  async decide(requestId: string, decision: 'approve' | 'reject', comment: string): Promise<void> {
    await this.step(`${decision === 'approve' ? 'Approve' : 'Reject'} request ${requestId}`, async () => {
      await this.openItem(requestId);
      await this.commentBox.fill(comment);
      await (decision === 'approve' ? this.approveButton : this.rejectButton).click();
      await this.confirmButton.click();
      await this.waitForIdle();
    });
  }

  /** Decides individual line items, then submits (for partial approval scenarios). */
  async decideItems(
    requestId: string,
    decisions: { entitlement: string; decision: 'approve' | 'reject'; comment: string }[],
  ): Promise<void> {
    await this.step(`Decide line items of request ${requestId}`, async () => {
      await this.openItem(requestId);
      for (const d of decisions) {
        const item = this.lineItem(d.entitlement);
        await item.getByRole('button', { name: d.decision === 'approve' ? /approve/i : /reject/i }).click();
        await item.getByLabel(/comment/i).fill(d.comment);
      }
      await this.confirmButton.click();
      await this.waitForIdle();
    });
  }
}
