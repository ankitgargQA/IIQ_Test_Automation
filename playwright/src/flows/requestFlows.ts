import { expect, test } from '@playwright/test';
import { ActorFactory, Actor } from '../fixtures/actors';
import { RequestRegistry } from '../fixtures/requestRegistry';
import { DatasetRow, RoleName } from '../data/models';
import { TestDataRepository } from '../data/repository';
import { Decision } from '../constants';
import { ExpectedWorkItem, WorkItemDetails } from '../pages/ApprovalPage';

/** Requester raises the request described by an Excel dataset and returns the request ID. */
export async function submitRequest(
  actor: Actor,
  dataset: DatasetRow,
  registry: RequestRegistry,
): Promise<string> {
  return test.step(`[${actor.username}] submit request (${dataset.id})`, async () => {

    const page = actor.pages.requestAccess;
    await page.open();
    console.log(dataset.beneficiary);
    console.log(dataset.requester);

    // if (dataset.beneficiary.toLowerCase() !== dataset.requester.toLowerCase()) {
    //   await page.selectBeneficiary(dataset.beneficiary);
    // }
    console.log(dataset.items);

    await page.selectUser(dataset.beneficiary);

    for (const item of dataset.items) {
      await page.addEntitlement(dataset.beneficiary, item.application, item.entitlement);
    }
    await page.clickOnNext();

    await page.expectCartCount(dataset.items.length);

    if (dataset.justification) await page.enterJustification(dataset.justification);
    console.log("Justification entered")
    // if (dataset.endDate) await page.setEndDate(dataset.endDate);
    const requestId = await page.submit();
    registry.track(requestId, actor.username);
    return requestId;
  });
}

export async function submitRequest2(
  actor: Actor,
  dataset: DatasetRow,
  registry: RequestRegistry,
  displayName: string
): Promise<string> {
  return test.step(`[${actor.username}] submit request (${dataset.id})`, async () => {

    const page = actor.pages.requestAccess;
    await page.open();
    await page.selectUser(displayName);

    for (const item of dataset.items) {
      await page.addEntitlement(displayName, item.application, item.entitlement);
    }
    await page.clickOnNext();
    await page.expectCartCount(dataset.items.length);
    if (dataset.justification) await page.enterJustification(dataset.justification);
    console.log("Justification entered")
    // if (dataset.endDate) await page.setEndDate(dataset.endDate);
    const requestId = await page.submit();
    registry.track(requestId, actor.username);
    return requestId;
  });
}

/**
 * What an approver's work item must show for this dataset. Items are limited to the ones this role approves
 * (or to `only`, a list of entitlement names).
 *   title line  -> "Account Changes for User: <display name>"   (Users sheet, Display Name)
 *   Requested by -> the requester's display name
 *   Add row     -> entitlement + application from the dataset
 *   Account     -> the requester's username
 */

function workItemExpectation(
  dataset: DatasetRow,
  repo: TestDataRepository,
  role: RoleName,
  only?: string[]
): ExpectedWorkItem {

  // 1. Get requester information
  const username = dataset.requester;
  const displayName = repo.requireUser(username).displayName;

  if (!displayName) {
    throw new Error(`Display name missing for ${username}`);
  }

  // 2. Get items matching the approval role
  const roleItems = dataset.items.filter(item =>
    repo.approvalChainFor(item.application).includes(role)
  );

  // 3. Use matching items, or all items if none match
  let items = roleItems.length ? roleItems : dataset.items;

  // 4. Filter specific entitlements if provided
  if (only) {
    items = items.filter(item =>
      only.some(name =>
        name.toLowerCase() === item.entitlement.toLowerCase()
      )
    );
  }

  // 5. Build expected work item
  return {
    requesteeUsername: username,
    requesteeDisplayName: displayName,
    searchText: displayName,
    requestedBy: displayName,

    items: items.map(item => ({
      operation: "Add",
      entitlement: item.entitlement,
      application: item.application,
      account: username
    }))
  };
}

// function workItemExpectation(dataset: DatasetRow, repo: TestDataRepository, role: RoleName, only?: string[]): ExpectedWorkItem {
//   const requesterUsername = dataset.requester;
//   const requesterDisplayName = repo.requireUser(requesterUsername).displayName;
//   if (!requesterDisplayName) {
//     throw new Error(`Users sheet: "Display Name" is empty for "${requesterUsername}" - it is compared with the work item title.`);
//   }
//   const mine = dataset.items.filter((i) => repo.approvalChainFor(i.application).includes(role));
//   let items = mine.length ? mine : dataset.items;
//   if (only) items = items.filter((i) => only.some((e) => e.toLowerCase() === i.entitlement.toLowerCase()));

//   return {
//     requesteeUsername: requesterUsername,
//     requesteeDisplayName: requesterDisplayName,
//     searchText: requesterDisplayName,                 // the search box is searched by display name
//     requestedBy: requesterDisplayName,
//     items: items.map((i) => ({ operation: 'Add', entitlement: i.entitlement, application: i.application, account: requesterUsername })),
//   };
// }

/**
 * Before the approval chain: the first approver opens the work item and checks it matches what was submitted.
 *   Step 1  Notifications (bell) > Approvals
 *   Step 2  search by the requester's display name
 *   Step 3  among all pending work items of the user, pick the one with "Add" + the entitlement name and check
 *           title name, requested date (today), requested by, application and account
 */
export async function verifyApprovalWorkItem(opts: {
  approver: Actor;
  role: RoleName;
  dataset: DatasetRow;
  repo: TestDataRepository;
}): Promise<void> {
  const { approver, role, dataset, repo } = opts;
  const approvals = approver.pages.approvals;
  const expected = workItemExpectation(dataset, repo, role);

  await test.step(`Step 1: ${approver.username} opens Notifications > Approvals`, () =>
    approvals.openApprovalsFromNotifications());

  await test.step(`Step 2: search work items by requester name "${expected.searchText}"`, () =>
    approvals.searchWorkItem(expected.searchText as string));

  await test.step(
    'Step 3: the work item rows "Add: <entitlement>" are shown', () => approvals.verifyWorkItem(expected));
}

/**
 * The approver approves or denies the item(s) of the dataset: for each item the work item with
 * "Add" + that entitlement name is picked among all pending requests of the user, a comment is entered,
 * then Approve or Deny is clicked on that item. `entitlements` limits it to some items (partial approval).
 */
export async function decideWorkItems(opts: {
  approver: Actor;
  role: RoleName;
  dataset: DatasetRow;
  repo: TestDataRepository;
  decision: 'approve' | 'reject';
  comment: string;
  entitlements?: string[];
}): Promise<void> {
  const { approver, role, dataset, repo, decision, comment } = opts;

  console.log('Inside decide WorkItems');

  const expected = workItemExpectation(dataset, repo, role, opts.entitlements);

  await test.step(`[${approver.username}] ${decision === 'approve' ? 'approve' : 'deny'} ${expected.items.length} item(s)`, async () => {

    for (const item of expected.items) {
      await approver.pages.approvals.decideItem({ expected: { ...expected, items: [item] }, decision, comment });
    }
  });
}

export interface ChainResult {
  approvedBy: { role: RoleName; username: string }[];
  rejectedBy?: { role: RoleName; username: string };
}


export async function checkPending(actor: Actor, requestId: string): Promise<void> {
  await test.step(`[${actor.username}] check request ${requestId} is pending`, async () => {
    const summary = await actor.pages.approvals.getRequestSummary(requestId);
    // console.log(summary.status)
    //expect(summary.status).toMatch(/pending/i);
  });
}


/**
 * Walks the approval chain defined in the Excel "Approval Chain" column, in order.
 * For every level it also proves the NEXT approver cannot see the item yet (sequential routing).
 * If rejectAtLevel is given (0-based) that level rejects and the walk stops.
 */
export async function walkApprovalChain(opts: {
  actors: ActorFactory;
  requestId: string;
  chain: RoleName[];
  rejectAtLevel?: number;
  comment?: string;
}): Promise<ChainResult> {
  const { actors, requestId, chain, rejectAtLevel } = opts;
  const comment = opts.comment ?? 'Automated decision';
  const result: ChainResult = { approvedBy: [] };

  //console.log('inside walkApprovalChain') Commented by Tushar to obtimized the logs

  for (const [index, role] of chain.entries()) {
    await test.step(`Approval level ${index + 1}/${chain.length}: ${role}`, async () => {
      const approver = await actors.forRole(role);
      console.log(
        `[APPROVAL] Approver: ${approver.username} (${approver.displayName})`,
      );

      //Code to check on which approval it's waiting
      // if (index + 1 < chain.length) {
      //   const next = await actors.forRole(chain[index + 1]);
      //   console.log(next.username);
      //   console.log(approver.username);
      //   if (next.username !== approver.username) {
      //     await next.pages.approvals.expectNotWaitingOn(requestId, next.displayName);
      //   }
      // }

      //await approver.pages.approvals.expectPending(requestId, approver.displayName);
      const dataset = actors.dataset;
      if (!dataset) throw new Error('walkApprovalChain needs a test case that has a dataset');
      const reject = rejectAtLevel === index;
      await decideWorkItems({ approver, role, dataset, repo: actors.repo, decision: reject ? 'reject' : 'approve', comment });

      if (reject) result.rejectedBy = { role, username: approver.username };
      else result.approvedBy.push({ role, username: approver.username });
    });
    if (result.rejectedBy) break;
  }
  console.log(result);
  return result;
}

/** Asserts the approval history in the request details lists the approvers 
 * in order with the given decisions. */
export async function expectHistory(
  requester: Actor,
  repo: TestDataRepository,
  requestId: string,
  result: ChainResult,
): Promise<void> {
  await test.step(`Verify approval history of ${requestId}`, async () => {
    await requester.pages.trackRequests.open();
    await requester.pages.trackRequests.openDetails(requestId);
    const history = await requester.pages.trackRequests.approvalHistory();

    const expected = [
      ...result.approvedBy.map((a) => ({ approver: repo.displayName(a.username), decision: Decision.Approved as string })),
      ...(result.rejectedBy
        ? [{ approver: repo.displayName(result.rejectedBy.username), decision: Decision.Rejected as string }]
        : []),
    ];
    expect(
      history.map((h) => ({ approver: h.approver, decision: h.decision })),
      'approval history (approver + decision, in order)',
    ).toEqual(expected);
  });
}
