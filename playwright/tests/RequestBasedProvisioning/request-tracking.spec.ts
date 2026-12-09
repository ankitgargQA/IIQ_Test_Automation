import { cases, expect, test } from '../../src/fixtures';
import type { TestArgs } from '../../src/fixtures';
import { RequestStatus } from '../../src/constants';
import { expectHistory, submitRequest2,submitRequest, walkApprovalChain,checkPending } from '../../src/flows/requestFlows';
import { copyFileSync } from 'fs';

type GrantArgs = Pick<TestArgs, 'actors' | 'caseData' | 'requests' | 'repo' | 'env'>;

//NEED TO CHANGE THE NAME LATED -  TUSHAR
for (const c of cases('AR-01006')) test(c.name, c.details, async ({ actors, caseData, requests, repo, env }) => {
  test.setTimeout(env.timeouts.test + env.timeouts.provisioning);

  const ds = caseData.ds;
  const user = repo.getUser(ds.requester); 
  const chain = repo.approvalChainForDataset(ds);
  const requester = await actors.forRole('Requester');
  const firstApprover = await actors.forRole(chain[0]);
  const managerDisplayName = user?.managerDisplayName;
  //const displayName = user?.displayName;
  const displayName= repo.displayName(ds.beneficiary);

  // 1. submit
  //const requestId = await submitRequest2(requester, ds, requests,displayName);
  //console.log(requestId);
  const requestId='37278';

  //TODO : Step-2 is not working
  //Go to MyWork->AccessRequest->And verify details :submit: pending, correct entitlement(s), waiting on the first approver
 
  await test.step('Requestor sees the request as pending', async () => {       // awaited
    const requestor = await actors.forRole('Requester');
    await checkPending(requestor, requestId);                                   // awaited
  });

//Before this add steps to open approval page

  // 3. approve through the chain from the Excel "Approval Chain" column
  await walkApprovalChain({ actors, requestId, chain });



  // 4. wait until completed, then read the final state
  await requester.pages.trackRequests.waitForStatus(requestId, RequestStatus.Completed);
  const done = await requester.pages.approvals.getRequestSummary(requestId);
  // expect(done.status).toMatch(/complet/i);
  // expect(done.items.every((i) => i.waitingOn === '')).toBe(true);
});

// for (const c of cases('AR-016_old')) test(c.name, c.details, async ({ actors, caseData, requests, repo, env }) => {
//   const requestId = await grantAndComplete({ actors, caseData, requests, repo, env });
//   const requester = await actors.forRole('Requester');
//   await requester.pages.trackRequests.openDetails(requestId);
//   await requester.pages.trackRequests.expectLineItemCount(caseData.ds.items.length);
// });

/** Submit + approve through the whole chain and wait until provisioning completes. */
async function grantAndComplete({ actors,
   caseData, requests, repo, env }: GrantArgs): Promise<string> {
  test.setTimeout(env.timeouts.test + env.timeouts.provisioning); // provisioning is asynchronous

  const requester = await actors.forRole('Requester');
    const ds = caseData.ds;
    const displayName= repo.displayName(ds.beneficiary);
    console.log(displayName);
     //const requestId = await submitRequest2(requester, caseData.ds, requests,displayName);
    // console.log(requestId);
    const requestId='37269';

  await walkApprovalChain({ actors, requestId, chain: repo.approvalChainForDataset(caseData.ds) });
 
  await requester.pages.trackRequests.waitForStatus(requestId, RequestStatus.Completed);
  return requestId;
}

for (const c of cases('AR-017')) test(c.name, c.details, async ({ actors, caseData, requests, repo, env }) => {
  await grantAndComplete({ actors, caseData, requests, repo, env });
  const requester = await actors.forRole('Requester');
  for (const item of caseData.ds.items) {
    await requester.pages.myAccess.expectEntitlement(item.application, item.entitlement);
  }
});

for (const c of cases('AR-018')) test(c.name, c.details, async ({ actors, caseData, requests, repo }) => {
  const requester = await actors.forRole('Requester');
  const requestId = await submitRequest(requester, caseData.ds, requests);
  const result = await walkApprovalChain({ actors, requestId, chain: repo.approvalChainForDataset(caseData.ds) });
  await expectHistory(requester, repo, requestId, result);
});

// AR-019 has no dataset in Excel ("—"): uses role.requester from the environment properties
for (const c of cases('AR-019')) test(c.name, c.details, async ({ actors }) => {
  const requester = await actors.forRole('Requester');
  const tracking = requester.pages.trackRequests;

  await tracking.open();
  expect(await tracking.rowCount(), 'Precondition: requester has at least one request').toBeGreaterThan(0);

  await tracking.filterByStatus(RequestStatus.PendingApproval);
  for (const status of await tracking.rowStatuses()) expect(status).toBe(RequestStatus.PendingApproval);
  await tracking.resetFilters();

  await tracking.sortByCreatedDate('desc');
  const desc = await tracking.rowDates();
  expect(desc).toEqual([...desc].sort((a, b) => b - a));

  await tracking.sortByCreatedDate('asc');
  const asc = await tracking.rowDates();
  expect(asc).toEqual([...asc].sort((a, b) => a - b));
});
