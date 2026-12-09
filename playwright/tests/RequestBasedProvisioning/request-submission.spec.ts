import { cases, test,expect } from '../../src/fixtures';
import { RequestStatus } from '../../src/constants';
import { submitRequest, submitRequest2 } from '../../src/flows/requestFlows';

/**
 * Each cases('AR-xxx') loop is generated from the matching row of the Excel sheet
 * (tags, priority, dataset(s) and expected result all come from the workbook).
 */


for (const c of cases('AR-001')) test(c.name, c.details, async ({ actors, caseData, requests,repo }) => {
  const requester = await actors.forRole('Requester');
  const requestId = await submitRequest(requester, caseData.ds, requests);
});


// for (const c of cases('AR-007')) test(c.name, c.details, async ({ actors, caseData,repo }) => {
//   const requester = await actors.forRole('Requester');
//   const ds = caseData.ds;  
//     const displayName = repo.displayName(ds.requester); 
//   await requester.pages.requestAccess.open();
//   for (const item of caseData.ds.items) {
//     await requester.pages.requestAccess.expectAlreadyAssigned(requester,ds,item.application, 
//       item.entitlement,displayName);
//   }
//   await requester.pages.requestAccess.expectCartCount(0);
// });




// for (const c of cases('AR-002')) test(c.name, c.details, async ({ actors, caseData, requests }) => {
//   const requester = await actors.forRole('Requester');
//   const requestId = await submitRequest(requester, caseData.ds, requests); // asserts cart count internally

//   await requester.pages.trackRequests.open();
//   await requester.pages.trackRequests.openDetails(requestId);
//   await requester.pages.trackRequests.expectLineItemCount(caseData.ds.items.length);
// });

// for (const c of cases('AR-003')) test(c.name, c.details, async ({ actors, caseData, requests, repo }) => {
//   const ds = caseData.ds;
//   const manager = await actors.forRole('Requester'); // dataset requester = manager acting on behalf
//   const requestId = await submitRequest(manager, ds, requests);

//   await manager.pages.trackRequests.open();
//   await manager.pages.trackRequests.openDetails(requestId);
//   await manager.pages.trackRequests.expectBeneficiary(repo.displayName(ds.beneficiary));
//   await manager.pages.trackRequests.expectRequestedBy(repo.displayName(ds.requester));
// });

// for (const c of cases('AR-004')) test(c.name, c.details, async ({ actors, caseData }) => {
//   const requester = await actors.forRole('Requester');
//   await requester.pages.requestAccess.open();
//  // await requester.pages.requestAccess.openRequestForOthers();
//   await requester.pages.requestAccess.expectBeneficiaryNotAvailable(caseData.ds.beneficiary);
// });

