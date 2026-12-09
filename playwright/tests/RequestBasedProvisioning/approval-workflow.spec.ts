import { cases, expect, test } from '../../src/fixtures';
import { AFTER_FULL_APPROVAL, Decision, PARTIAL_OUTCOME, RequestStatus } from '../../src/constants';
import { decideWorkItems, expectHistory, submitRequest,submitRequest2, walkApprovalChain } from '../../src/flows/requestFlows';


for (const c of cases('AR-011')) test(c.name, c.details, async ({ actors, caseData, requests, repo }) => {
  const chain = repo.approvalChainForDataset(caseData.ds);
  expect(chain.length, 'Need at least two approval levels').toBeGreaterThanOrEqual(2);

  const requester = await actors.forRole('Requester');
  const requestId = await submitRequest(requester, caseData.ds, requests);
  const result = await walkApprovalChain({
    actors,
    requestId,
    chain,
    rejectAtLevel: chain.length - 1, // last approver rejects
    comment: 'Rejected at final level by automation',
  });

  await requester.pages.trackRequests.open();
  await requester.pages.trackRequests.expectStatus(requestId, RequestStatus.Rejected);
  await expectHistory(requester, repo, requestId, result); // earlier approvals retained + final rejection
});

for (const c of cases('AR-012')) test(c.name, c.details, async ({ actors, caseData, requests, repo }) => {
  const chain = repo.approvalChainForDataset(caseData.ds); // e.g. Manager > App Owner > Security
  expect(chain, 'Three-level chain expected in Excel').toHaveLength(3);
  expect(chain).toContain('Security');

  const requester = await actors.forRole('Requester');
  const requestId = await submitRequest(requester, caseData.ds, requests);
  const result = await walkApprovalChain({ actors, requestId, chain });

  await requester.pages.trackRequests.expectStatusOneOf(requestId, AFTER_FULL_APPROVAL);
  await expectHistory(requester, repo, requestId, result);
});

for (const c of cases('AR-013')) test(c.name, c.details, async ({ actors, caseData, requests, repo }) => {
  const ds = caseData.ds;
  // Only items whose application routes to the Manager can be decided here (auto-approve apps are skipped)
  const approvable = ds.items.filter((i) => repo.approvalChainFor(i.application).includes('Manager'));
  expect(approvable.length, 'Need >= 2 manager-approvable items in dataset').toBeGreaterThanOrEqual(2);

  const requester = await actors.forRole('Requester');
  const manager = await actors.forRole('Manager');
  const requestId = await submitRequest(requester, ds, requests);

  await requester.pages.approvals.expectPending(requestId, actors.displayNameForRole('Manager'));
  const decisions = approvable.map((item, index) => ({
    entitlement: item.entitlement,
    decision: index === approvable.length - 1 ? ('reject' as const) : ('approve' as const),
    comment: index === approvable.length - 1 ? 'Rejected item (partial approval test)' : 'Approved item',
  }));
   for (const d of decisions) {
    await decideWorkItems({ approver: manager, role: 'Manager', dataset: ds, repo, decision: d.decision, comment: d.comment, entitlements: [d.entitlement] });
  }

  await requester.pages.trackRequests.expectStatusOneOf(requestId, PARTIAL_OUTCOME);
  await requester.pages.trackRequests.openDetails(requestId);
  for (const d of decisions) {
    const expected = d.decision === 'approve' ? Decision.Approved : Decision.Rejected;
    await requester.pages.trackRequests.expectLineItemStatus(d.entitlement, expected);
  }
});
