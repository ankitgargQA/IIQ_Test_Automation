import { escapeRegExp } from '../utils/text';
import { BasePage } from './BasePage';
import { expect, Locator, Page, test } from '@playwright/test';

export interface RequestItemStatus {
  operation: string;    // Add / Remove
  type: string;         // Entitlement / Role ...
  entitlement: string;  // e.g. 00001203213_UAT_NW_L2
  application: string;  // e.g. ZURICH UAT
  waitingOn: string;    // approver display name, e.g. ZUKTest Manager ('' when nobody is pending)
}

export interface RequestSummary {
  requestId: string;
  status: string;       // e.g. "Request pending"
  items: RequestItemStatus[];
    /** Visible text of the whole card as read by the browser - printed in failure messages for diagnosis. */
  rawText: string;
}

/** Parses the visible text of one request card on My Work > Access Requests. */
export function parseRequestCardText(text: string): RequestSummary {
  // "Waiting on:" may be inline with its value, inline with the entitlement, or the value may be on the NEXT line
  // (label and value in separate elements) - normalise spaces and split before every "Waiting on:" label
  const lines = text
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .flatMap((l) => l.split(/(?=Waiting on\s*:)/i))
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const summary: RequestSummary = { requestId: '', status: '', items: [], rawText: text };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];

    const id = /Request ID:\s*(\S+)/i.exec(line);
    if (id && !summary.requestId) summary.requestId = id[1];

    // IIQ 9.0: "Request completed on 12/1/26"
    if (/^Request\s+completed\b/i.test(line)) {
      summary.status = 'Complete';
      continue;
    }

// Older IIQ format: "Request pending", "Request complete", etc.
    if (!summary.status && /^Request\s+(?!Access\b|ID\b)\S/i.test(line)) {
      summary.status = line;
    }

    const item = /^(Add|Remove)\s+([A-Za-z ]+?):\s*(.+)\s+on\s+(.+)$/i.exec(line);
    if (item) {
      summary.items.push({
        operation: item[1],
        type: item[2].trim(),
        entitlement: item[3].trim(),
        application: item[4].trim(),
        waitingOn: '',
      });
      continue;
    }

    const waiting = /^Waiting on\s*:\s*(.*)$/i.exec(line);
    if (waiting && summary.items.length) {
      let value = waiting[1].trim();
      // label alone on its line -> the value is the next line (unless that is another label / entitlement row)
      if (!value && idx + 1 < lines.length && !/^(Add|Remove)\s|^Waiting on|^Cancel Request|^Details$/i.test(lines[idx + 1])) {
        value = lines[idx + 1];
        idx++;
      }
      const last = summary.items[summary.items.length - 1];
      if (!last.waitingOn) last.waitingOn = value;
    }
  }
  return summary;
}

export interface WorkItemEntry {
  operation: string;    // Add / Remove
  entitlement: string;  // 00001203213_UAT_NW_L2   (the DN in brackets is ignored)
  application: string;  // ZURICH UAT
  attribute: string;    // memberOf
  account: string;      // AOB.TEST01
}

export interface WorkItemDetails {
  title: string;          // "Owner Approval - Account Changes for User: Aob Test01"
  requesteeName: string;  // "Aob Test01"  (name after "Account Changes for User:")
  requestedOn: string;    // "Nov 15, 2026 12:31:11 PM"
  requestedBy: string;    // "Aob Test01"
  workItemId: string;     // "42088"
  items: WorkItemEntry[];
  rawText: string;
}

export interface ExpectedWorkItem {
  requesteeUsername: string;       // login of the user the access is for, e.g. AOB.TEST01 (used to search and to find the card)
  requesteeDisplayName?: string;   // optional: when given, the name after "Account Changes for User:" must equal it
  requestedBy: string;             // display name shown after "Requested by:"
  requestedOn?: Date;              // default: today
  searchText?: string;             // what to type in the search box (default: requesteeUsername)
  items: { operation?: string; entitlement: string; application: string; account?: string }[];
}


/**
 * Parses the visible text of one work item card (Approvals page). Works whether labels and values are on the
 * same line or on separate lines, and with entitlement names that contain spaces ("Adobe Acrobat").
 */
export function parseWorkItemText(text: string): WorkItemDetails {
  // one segment per label: a label starts a new segment even when several share a line
  const segments = text
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .flatMap((l) => l.split(/(?=\b(?:Requested on|Requested by|Work Item ID|Application|Attribute|Account):)/i))
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const details: WorkItemDetails = { title: '', requesteeName: '', requestedOn: '', requestedBy: '', workItemId: '', items: [], rawText: text };
  const isLabel = (seg: string) => /^(Requested on|Requested by|Work Item ID|Application|Attribute|Account|Add|Remove):/i.test(seg);
  // entitlement text without the trailing comment count + "Approve / Deny" buttons (even when their text is glued on)
  // and without the "(CN=..., OU=...)" suffix
  const cleanName = (raw: string) =>
    raw.replace(/\s*\d*\s*Approve\s*(Deny|Reject)\s*$/i, '').replace(/\s*\((?:CN|OU|DC|UID)=.*\)\s*$/i, '').trim();

  let current: WorkItemEntry | undefined;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];

    const title = /^(.*?Account Changes for User:\s*(.+?))(?:\s*\|.*)?$/i.exec(seg);
    if (title && !details.title) {
      details.title = title[1].trim();
      details.requesteeName = title[2].trim();
      continue;
    }

    const m = /^(Requested on|Requested by|Work Item ID|Add|Remove|Application|Attribute|Account):\s*(.*)$/i.exec(seg);
    if (!m) continue;
    // value on the same segment, or on the next one when the label stands alone
    let value = m[2].trim();
    if (!value && segments[i + 1] && !isLabel(segments[i + 1])) value = segments[++i];

    switch (m[1].toLowerCase()) {
      case 'requested on': details.requestedOn = value; break;
      case 'requested by': details.requestedBy = value; break;
      case 'work item id': details.workItemId = value.split(' ')[0]; break;
      case 'add':
      case 'remove':
        current = { operation: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), entitlement: cleanName(value), application: '', attribute: '', account: '' };
        details.items.push(current);
        break;
      case 'application': if (current) current.application = value; break;
      case 'attribute': if (current) current.attribute = value; break;
      case 'account': if (current) current.account = value.replace(/(\s+(Approve|Deny|Reject))+$/i, '').trim(); break;
    }
  }
  return details;
}

const sameLocalDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();


/** Compares a work item with what we expect. Returns one plain sentence per difference (empty list = it matches). */
export function compareWorkItem(actual: WorkItemDetails, expected: ExpectedWorkItem): string[] {
  const problems: string[] = [];
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const check = (what: string, found: string, wanted: string) => {
    if (!same(found, wanted)) problems.push(`${what}: found "${found}", expected "${wanted}"`);
  };

  if (expected.requesteeDisplayName) check('Title user (Account Changes for User)', actual.requesteeName, expected.requesteeDisplayName);
  check('Requested by', actual.requestedBy, expected.requestedBy);

  const wanted = expected.requestedOn ?? new Date();
  const when = new Date(actual.requestedOn);
  if (Number.isNaN(when.getTime())) problems.push(`Requested on: found "${actual.requestedOn}", which is not a readable date`);
  else if (!sameLocalDay(when, wanted)) problems.push(`Requested on: found "${actual.requestedOn}", expected today (${wanted.toDateString()})`);

  for (const exp of expected.items) {
    const found = actual.items.find((i) => same(i.entitlement, exp.entitlement));
    if (!found) {
      problems.push(`Add: "${exp.entitlement}" is not in this work item (it has: ${actual.items.map((i) => i.entitlement).join(', ') || 'no items'})`);
      continue;
    }
    check(`"${exp.entitlement}" method`, found.operation, exp.operation ?? 'Add');
    check(`"${exp.entitlement}" Application`, found.application, exp.application);
    if (exp.account) check(`"${exp.entitlement}" Account`, found.account, exp.account);
  }
  return problems;
}


/**
 * The entitlement shown in an "Add: <name> (CN=..., OU=...)" row: the text after "Add:" without the (CN=...)
 * part and without button text. Used to match the name EXACTLY ("Adobe Acrobat" is not "Adobe Acrobat Reader").
 */
export function entitlementOfRow(rowText: string): string {
  const lines = rowText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const at = lines.findIndex((l) => /^Add:/i.test(l));
  if (at < 0) return '';
  let name = lines[at].replace(/^Add:\s*/i, '');
  if (!name && lines[at + 1]) name = lines[at + 1];            // label and name on separate lines
  return name.replace(/\s*\d*\s*Approve\s*(Deny|Reject)\s*$/i, '').replace(/\s*\((?:CN|OU|DC|UID)=.*$/i, '').trim();
}

export class ApprovalsPage extends BasePage {
  // ---- locators (adjust with the Inspector's "Pick locator" if needed) ----
  private get searchBox() { return this.page.getByRole('textbox').first(); }

  /**
   * The request card: the innermost <div> that contains BOTH "Request ID: <id>" and an
   * "Add/Remove <type>:" line. Works without knowing the card's CSS class.
   */

  // Change by Tushar - Not able to fetch the completion state
  private requestCard(requestId: string): Locator {
  const paddedRequestId = requestId.padStart(10, '0');

  return this.page
    .locator(`#identityRequestId-${paddedRequestId}`)
    .locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " panel ")][1]');
}


  // ---- work items on My Work > Approvals (DUMMY locators - tell me the real HTML) ----
  private workItem(requestId: string): Locator {
    return this.page.getByTestId('approval-item').filter({ hasText: requestId });
  }


  private get commentBox() { return this.page.getByRole('textbox', { name: 'A business justification for' }); }
  private get approveButton() { return this.page.getByRole('button', { name: /^Approve request Add/i }); }
  private get rejectButton() { return this.page.getByRole('button', { name: /^Deny request Add/i }); }
  private get confirmButton() { return this.page.getByRole('button', { name: /confirm|Complete|Post|submit decision/i }); }
  private get detailLineItems() { return this.page.getByTestId('approval-line-item'); }
 private get completeButton() { return this.page.getByRole('button', { name: /confirm|Complete/i }); }
 
  private lineItem(entitlement: string): Locator {
    return this.detailLineItems.filter({ hasText: entitlement });
  }
  // ---- Notifications (bell) > Approvals, work item search (locators: adjust with "Pick locator") ----
  private get bellButton() {
    return this.page
      .getByRole('button', { name: /notification|work items?/i })
      .or(this.page.getByRole('menuitem', { name: /notification|work items?/i }))
      .or(this.page.getByRole('link', { name: /notification|work items?/i }))
      .or(this.page.locator('[class*="fa-bell"], [class*="bell"]'))
      .first();
  }


  private get workItemSearch() {
    return this.page.getByPlaceholder(/Search Work Item ID or Requestee Name/i);
  }

  /** Everything on the page that shows "Add: <entitlement>". 
   * The name may continue ("Adobe Acrobat Reader"), so see findRow. */
  private addRows(entitlement: string): Locator {
    return this.page.getByText(new RegExp(`Add:\\s*${escapeRegExp(entitlement)}`, 'i'));
  }

  /** The row "Add: <entitlement>" with exactly this name. If several work items have it, the first one listed. */
private async findRow(entitlement: string): Promise<Locator | undefined> {

  const rows = this.addRows(entitlement);
  const texts = await rows.allInnerTexts();
  const expected = entitlement.trim().toLowerCase();

  const index = texts.findIndex(text =>
    entitlementOfRow(text).trim().toLowerCase() === expected
  );

  if (index === -1) return undefined;

  return rows.nth(index);
}


  /** How many rows "Add: <entitlement>" (exact name) are shown. */
  private async countRows(entitlement: string): Promise<number> {
    const texts = await this.addRows(entitlement).allInnerTexts();
    return texts.filter((t) => entitlementOfRow(t).toLowerCase() === entitlement.trim().toLowerCase()).length;
  }

  /**
   * A button of one item. The page gives every button a long accessible name, e.g.
   * "Approve request Add Chile Test Deny (CN=...) in Approval Work Item 42345", so the entitlement name finds it.
   * (If the same entitlement is in several work items, the first one listed.)
   */
  private itemButton(action: 'approve' | 'deny' | 'comment', entitlement: string): Locator {
    const start = { approve: 'Approve request', deny: '(?:Deny|Reject) request', comment: 'Comments on request' }[action];
    const name = new RegExp(`^${start}\\s+Add\\s+${escapeRegExp(entitlement)}(?=\\s*\\(|\\s+in\\b|\\s*$)`, 'i');
    return this.page.getByRole('button', { name }).first();
  }

  /** Explains what is on the page when the row was not found. */
  private async noRowMessage(entitlement: string): Promise<string> {
    const lines = (await this.page.locator('body').innerText()).split(/\r?\n/).map((l) => l.trim());
    const rows = lines.filter((l) => /^Add:/i.test(l)).slice(0, 5);
    return `No row "Add: ${entitlement}" found on the page. "Add:" rows on the page: ${rows.length ? JSON.stringify(rows) : 'none'}`;
  }

  // ---- navigation (menu only - no URLs) ----
  /** My Work > Approvals */
  async open(): Promise<void> {
    await this.step('Open Request Access', () => this.goto('trackRequests'));
    //await this.openMenu('My Work', /^Approvals?$/i);
  }

  /** Step 1: bell icon (Notifications) > "Approvals" in the Work Items dropdown. */
  async openApprovalsFromNotifications(): Promise<void> {
    await this.step('Notifications > Approvals', async () => {
      await this.bellButton.click();
      await this.page.getByRole('menuitem', { name: 'Approvals' }).click();
     // await this.workItemsDropdown.getByText(/Approvals/i).first().click();
      await expect(this.workItemSearch, 'Approvals page should be open (search box visible)').toBeVisible();
      await this.waitForIdle();
    });
  }

  /** Step 2: search the Approvals page by by requestee username (or work item ID) */
  async searchWorkItem(textToSearch: string): Promise<void> {
    await this.step(`Search work items: "${textToSearch}"`, async () => {
      await this.workItemSearch.fill(textToSearch);
      await this.workItemSearch.press('Enter');
      await this.waitForIdle();
    });
  }
  
  /**
   * Step 3: every item we expect is shown as a row "Add: <entitlement>". Nothing else is compared.
   * The page is searched again until the rows appear (work items are created asynchronously).
   */
async verifyWorkItem(expected: ExpectedWorkItem): Promise<void> {

  await this.step("Verify work item", async () => {

    let attempt = 0; // Step 1: Initialize counter

    await expect(async () => {

      attempt++; // Step 2: Increase counter on every retry


      for (const item of expected.items) {

        const row = await this.findRow(item.entitlement);


        if (!row) {
          throw new Error(
            await this.noRowMessage(item.entitlement)
          );
        }
      }

    }).toPass({
      timeout: this.env.timeouts.expect * 10,
      intervals: [this.env.timeouts.pollInterval]
    });

  });
}
  

  private async ensureOnApprovals(): Promise<void> {
    if (!(await this.workItemSearch.isVisible())) await this.openApprovalsFromNotifications();
  }

  // /** Opens the comment box of one item, types the comment and saves it (the box itself: confirm with "Pick locator"). */
  // private async addComment(entitlement: string, comment: string): Promise<void> {
  //   await this.step('Add comment', async () => {
  //     await this.itemButton('comment', entitlement).click();
  //     const box = this.page.getByRole('textbox', { name: /comment/i }).or(this.page.locator('textarea')).last();
  //     await box.fill(comment);
  //     const save = this.page.getByRole('button', { name: /^(save|ok|add comment|done|submit)$/i }).first();
  //     if (await save.isVisible()) await save.click();
  //   });
  // }

  /** Clicks an optional confirmation button if one appears within 2 seconds; does nothing otherwise. */
  private async clickIfAsked(name: RegExp): Promise<void> {
    const button = this.page.getByRole('button', { name }).first();
    try {
      await button.waitFor({ state: 'visible', timeout: 2000 });
      await button.click();
    } catch {
      /* no confirmation dialog - that is fine */
    }
  }

  /**
   * Approves or denies ONE item: finds the row "Add: <entitlement>", enters the comment, then clicks that item's
   * Approve or Deny button. Nothing else is compared.
   */
  async decideItem(opts: { expected: ExpectedWorkItem; decision: 'approve' | 'reject'; comment: string }): Promise<void> {
    const { expected, decision, comment } = opts;
    const entitlement = expected.items[0].entitlement;
    const searchText = expected.searchText ?? expected.requesteeUsername;
    const decisionButton = this.itemButton(decision === 'approve' ? 'approve' : 'deny', entitlement);

    await this.step(`${decision === 'approve' ? 'Approve' : 'Deny'} "${entitlement}" for ${searchText}`, async () => {
      // 1. search until the row "Add: <entitlement>" is shown
      let attempt = 0; // Step 1: Initialize counter
      await expect(async () => {
        await this.ensureOnApprovals();
       // await this.searchWorkItem(searchText);
        attempt++; // Step 2: Increase counter on every retry
           for (const item of expected.items) {

        const row = await this.findRow(item.entitlement);
        console.log("Entitlement:", item.entitlement);
        console.log("Row found:", row !== undefined);

        if (!row) {
          throw new Error( await this.noRowMessage(item.entitlement));
        }
      }

    }).toPass({
      timeout: this.env.timeouts.expect * 10,
      intervals: [this.env.timeouts.pollInterval]
    });

      const rowsBefore = await this.countRows(entitlement);

      // 2. comment, then Approve / Deny on that item
     // await this.addComment(entitlement, comment);
      await decisionButton.click();
      await this.clickIfAsked(/^(confirm|yes|ok|complete)$/i);

      // 3. the decision is registered: the button is highlighted ("active"), or the item has left the list
      //    (no new search here: a search could reset a decision that is not completed yet)
      await expect(async () => {
        if ((await this.countRows(entitlement)) < rowsBefore) return;
        await expect(decisionButton).toHaveClass(/\bactive\b/, { timeout: 1000 });
      }, `"${entitlement}": the ${decision === 'approve' ? 'Approve' : 'Deny'} decision was not registered`).toPass({ timeout: this.env.timeouts.expect * 2, intervals: [1000] });
    });
  }
 

  /** My Work > Access Requests */
  async openAccessRequests(): Promise<void> {
    await this.openMenu('My Work', /^Access Requests?$/i);
  }

  //  async openApprovals(): Promise<void> {
  //   await this.approvalsPage();
  // }
  

  // ---- Access Requests search ---- 
  //Change by Tushar - Not able to pick completion state
  async searchRequest(requestId: string): Promise<void> {
  await this.step(`Search request ${requestId}`, async () => {
    await this.searchBox.fill(requestId);
    await this.searchBox.press('Enter');

    await this.waitForIdle();

    // IIQ 9.0: wait until Access Requests finishes loading search results
    await expect(
      this.page.getByText('Loading Data ...', { exact: true }),
    ).toBeHidden({
      timeout: this.env.timeouts.provisioning,
    });
  });
}

  /** Reads status, entitlement(s) and "Waiting on" of a request already shown by searchRequest(). null = not shown. */
 async tryGetSummary(requestId: string): Promise<RequestSummary | null> {
  const card = this.requestCard(requestId);

  if ((await card.count()) === 0) {
    return null;
  }

  return parseRequestCardText(await card.innerText());
}


/** Open My Work > Access Requests, search the ID and return what the card shows. */

  async getRequestSummary(requestId: string): Promise<RequestSummary> {
  return this.step(`Read status of request ${requestId}`, async () => {
    await this.openAccessRequests();
    await this.searchRequest(requestId);
    await expect(this.requestCard(requestId), `request ${requestId} should be listed`).toBeVisible();
    return (await this.tryGetSummary(requestId))!;
  });
}


  // /** Open My Work > Access Requests, search the ID and return what the card shows. */
  // async getRequestSummary2(requestId: string): Promise<RequestSummary> {
  //   return this.step(`Read status of request ${requestId}`, async () => {
  //     await this.openApprovals();
  //     //await this.openAccessRequests();
  //     await this.searchRequest(requestId);
  //     //await expect(this.requestCard(requestId), `request ${requestId} should be listed`).toBeVisible();
  //     return (await this.tryGetSummary(requestId))!;
  //   });
  // }

  /**
   * Request is pending and (optionally) waiting on the given approver display name.
   * Re-searches until it matches or the timeout expires; the failure message shows the actual state.
   */
  async expectPending(requestId: string, approverName?: string): Promise<void> {
    await this.step(
      `Verify request ${requestId} is pending${approverName ? ` and waiting on ${approverName}` : ''}`,
      async () => {
        await this.openAccessRequests();
        await expect
          .poll(async () => {
            await this.searchRequest(requestId);
            const s = await this.tryGetSummary(requestId);
            if (!s) return 'request not found in the list';
            if (!/pending/i.test(s.status)) return `status is "${s.status}"`;
            if (approverName && !s.items.some((i) => i.waitingOn.toLowerCase().includes(approverName.toLowerCase()))) {
              return `waiting on [${s.items.map((i) => i.waitingOn).join(', ')}] instead of "${approverName}"`;
            }
            return 'OK';
          }, {
            timeout: this.env.timeouts.expect * 2,
            intervals: [this.env.timeouts.pollInterval],
            message: `Request ${requestId} pending check`,
          })
          .toBe('OK');
      },
    );
  }

  /** The request must NOT be waiting on this approver (e.g. a later approval level). Not listed = also fine. */
  async expectNotWaitingOn(requestId: string, approverName: string): Promise<void> {
    await this.step(`Verify request ${requestId} is NOT waiting on ${approverName}`, async () => {
      await this.openAccessRequests();
      await this.searchRequest(requestId);
      const s = await this.tryGetSummary(requestId);
      if (!s) return;
      for (const item of s.items) {
        expect(item.waitingOn.toLowerCase(), `"${item.entitlement}" is waiting on`).not.toContain(approverName.toLowerCase());
      }
    });
  }

  // ---- approve / reject on My Work > Approvals (still dummy locators) ----
  async openItem(requestId: string): Promise<void> {
    await this.workItem(requestId).click();
    await this.waitForIdle();
  }

  /** Approves or rejects the whole work item. */
  async decide(requestId: string, decision: 'approve' | 'reject', comment: string): Promise<void> {
    await this.step(`${decision === 'approve' ? 'Approve' : 'Reject'} request ${requestId}`, async () => {
      //await this.open();
      //await this.openItem(requestId);
      //await this.commentBox.fill(comment);
      await (decision === 'approve' ? this.approveButton : this.rejectButton).click();
      await this.commentBox.fill(comment);
      await this.confirmButton.click();
      await this.waitForIdle();
      await this.completeButton.click();
    });
  }

  /** Decides individual line items, then submits (for partial approval scenarios). */
  async decideItems(
    requestId: string,
    decisions: { entitlement: string; decision: 'approve' | 'reject'; comment: string }[],
  ): Promise<void> {
    await this.step(`Decide line items of request ${requestId}`, async () => {
      await this.open();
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

    /**
   * Polls My Work > Access Requests until the request status matches `pattern` (e.g. /complet/i).
   * Keeps polling while the card is missing; on timeout the failure message shows the last status seen.
   */
  async waitForStatus(
    requestId: string,
    pattern: RegExp,
    timeout = this.env.timeouts.provisioning,
  ): Promise<RequestSummary> {
    return this.step(`Wait for request ${requestId} status to match ${pattern}`, async () => {
      await this.openAccessRequests();
      let last = null as RequestSummary | null;
      await expect
        .poll(async () => {
          await this.searchRequest(requestId);
          last = await this.tryGetSummary(requestId);
          return last ? last.status : 'request not found in the list';
        }, {
          timeout,
          intervals: [this.env.timeouts.pollInterval],
          message: `Request ${requestId} status check`,
        })
        .toMatch(pattern);
      return last as unknown as RequestSummary;
    });
  }

}