import { expect, Locator } from '@playwright/test';
import { BasePage } from './BasePage';

export interface HistoryEntry {
  approver: string;
  decision: string;
  comment: string;
}

export class TrackRequestsPage extends BasePage {
  // ---- list locators (DUMMY) ----
  private row(requestId: string): Locator {
    return this.page.getByTestId('request-row').filter({ hasText: requestId });
  }
  private get allRows() { return this.page.getByTestId('request-row'); }
  private get statusFilter() { return this.page.getByLabel(/status filter|filter by status/i); }
  private get clearFilters() { return this.page.getByRole('button', { name: /clear (all )?filters/i }); }
  private get sortByCreated() { return this.page.getByRole('columnheader', { name: /created|date/i }); }

  // ---- details locators (DUMMY) ----
  private get detailsBeneficiary() { return this.page.getByTestId('details-beneficiary'); }
  private get detailsRequestedBy() { return this.page.getByTestId('details-requested-by'); }
  private get lineItems() { return this.page.getByTestId('details-line-item'); }
  private get historyRows() { return this.page.getByTestId('approval-history-row'); }
  private get cancelButton() { return this.page.getByRole('button', { name: /cancel request/i }); }

  private lineItem(entitlement: string): Locator {
    return this.lineItems.filter({ hasText: entitlement });
  }

  async open(): Promise<void> {
    await this.step('Open Track Requests', () => this.goto('trackRequests'));
  }

  async statusOf(requestId: string): Promise<string> {
    return (await this.row(requestId).getByTestId('request-status').innerText()).trim();
  }

  async expectStatus(requestId: string, status: string): Promise<void> {
    await this.step(`Verify request ${requestId} status is "${status}"`, async () => {
      await expect(this.row(requestId).getByTestId('request-status')).toHaveText(status);
    });
  }

  async expectStatusOneOf(requestId: string, statuses: string[]): Promise<void> {
    await this.step(`Verify request ${requestId} status is one of [${statuses.join(', ')}]`, async () => {
      await expect
        .poll(async () => {
          //await this.open();
           await this.openAccessRequests();
          return statuses.includes(await this.statusOf(requestId));
        }, { timeout: this.env.timeouts.expect * 2, intervals: [this.env.timeouts.pollInterval] })
        .toBe(true);
    });
  }

  /** Polls (reloading the list) until the request reaches the status or the provisioning timeout expires. */
  async waitForStatus(requestId: string, status: string, timeout = this.env.timeouts.provisioning): Promise<void> {
    await this.step(`Wait for request ${requestId} to reach "${status}"`, async () => {
      await expect
        .poll(async () => {

          await this.open();
          await this.openAccessRequests();
          return this.statusOf(requestId);
        }, { timeout, intervals: [this.env.timeouts.pollInterval], message: `Request ${requestId} did not reach "${status}"` })
        .toBe(status);
    });
  }

  
  async openAccessRequests(): Promise<void> {
    await this.openMenu('My Work', /^Access Requests?$/i);
  }

  async openDetails(requestId: string): Promise<void> {
    await this.step(`Open details of request ${requestId}`, async () => {
      await this.row(requestId).click();
      await this.waitForIdle();
    });
  }

  async expectBeneficiary(displayName: string): Promise<void> {
    await expect(this.detailsBeneficiary).toContainText(displayName);
  }

  async expectRequestedBy(displayName: string): Promise<void> {
    await expect(this.detailsRequestedBy).toContainText(displayName);
  }

  async expectLineItemCount(count: number): Promise<void> {
    await expect(this.lineItems).toHaveCount(count);
  }

  async expectLineItemStatus(entitlement: string, status: string): Promise<void> {
    await expect(this.lineItem(entitlement).getByTestId('line-item-status')).toHaveText(status);
  }

  async approvalHistory(): Promise<HistoryEntry[]> {
    const rows = await this.historyRows.all();
    const entries: HistoryEntry[] = [];
    for (const r of rows) {
      entries.push({
        approver: (await r.getByTestId('history-approver').innerText()).trim(),
        decision: (await r.getByTestId('history-decision').innerText()).trim(),
        comment: (await r.getByTestId('history-comment').innerText()).trim(),
      });
    }
    return entries;
  }

  async cancelIfPending(requestId: string): Promise<void> {
    await this.open();
    if ((await this.row(requestId).count()) === 0) return;
    if ((await this.statusOf(requestId)) !== 'Pending Approval') return;
    await this.openDetails(requestId);
    await this.cancelButton.click();
    await this.page.getByRole('button', { name: /confirm|yes/i }).click();
  }

  // ---- list filtering / sorting ----
  async rowCount(): Promise<number> {
    return this.allRows.count();
  }

  async filterByStatus(status: string): Promise<void> {
    await this.step(`Filter requests by status "${status}"`, async () => {
      await this.statusFilter.selectOption({ label: status });
      await this.waitForIdle();
    });
  }

  async resetFilters(): Promise<void> {
    await this.clearFilters.click();
    await this.waitForIdle();
  }

  async rowStatuses(): Promise<string[]> {
    return (await this.allRows.getByTestId('request-status').allInnerTexts()).map((s) => s.trim());
  }

  async rowDates(): Promise<number[]> {
    const texts = await this.allRows.getByTestId('request-created').allInnerTexts();
    return texts.map((t) => Date.parse(t.trim()));
  }

  /** Clicks the "Created" column header until the requested direction is active. */
  async sortByCreatedDate(direction: 'asc' | 'desc'): Promise<void> {
    await this.step(`Sort requests by created date (${direction})`, async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await this.sortByCreated.getAttribute('aria-sort');
        if (current === (direction === 'asc' ? 'ascending' : 'descending')) return;
        await this.sortByCreated.click();
        await this.waitForIdle();
      }
      throw new Error(`Could not set created-date sort to ${direction}`);
    });
  }
}
