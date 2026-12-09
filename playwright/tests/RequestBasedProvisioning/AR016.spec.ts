import { cases, expect, test } from '../../src/fixtures';
import {
  submitRequest2,
  verifyApprovalWorkItem,
  walkApprovalChain,
} from '../../src/flows/requestFlows';


for (const c of cases('AR-016')) {
  test(
    c.name,
    c.details,
    async ({ actors, caseData, requests, repo, env }) => {

      test.setTimeout(
        env.timeouts.test +
        env.timeouts.provisioning * 4,
      );

      // --------------------------------------------------
      // Data from Excel
      // --------------------------------------------------

      const ds = caseData.ds;

      const chain =
        repo.approvalChainForDataset(ds);

      const displayName =
        repo.displayName(ds.requester);

      expect(
        chain.length,
        `Approval chain for "${ds.items[0].application}" in the Applications sheet`,
      ).toBeGreaterThan(0);

      const expectedEntitlements =
        ds.items
          .map((item) => item.entitlement)
          .sort();

      console.log(
        '[AR-016] Expected entitlements:',
        expectedEntitlements,
      );

      // --------------------------------------------------
      // Actors used for request and approval
      // --------------------------------------------------

      const requester =
        await actors.forRole('Requester');

      const firstApprover =
        await actors.forRole(chain[0]);

      /*
       * Do not create taskAdmin here.
       *
       * If taskAdmin is created here, the admin browser remains
       * idle during request submission and the complete approval
       * flow. Create the actor immediately before task execution.
       */

      // --------------------------------------------------
      // 1. Submit request
      // --------------------------------------------------

      const requestId =
        await submitRequest2(
          requester,
          ds,
          requests,
          displayName,
        );

      console.log(
        `[AR-016] Created request: ${requestId}`,
      );

      // --------------------------------------------------
      // 2. Verify initial pending state
      // --------------------------------------------------

      await test.step(
        'Request is pending and waiting on the first approver',
        async () => {

          const pending =
            await requester.pages.approvals
              .getRequestSummary(requestId);

          expect(
            pending.status,
            'status right after submit',
          ).toMatch(/pending/i);

          expect(
            pending.items
              .map((item) => item.entitlement)
              .sort(),
            'entitlements on the request',
          ).toEqual(expectedEntitlements);

          expect(
            pending.items.some((item) =>
              item.waitingOn
                .toLowerCase()
                .includes(
                  firstApprover.displayName.toLowerCase(),
                ),
            ),
            `"Waiting on" should contain "${firstApprover.displayName}"`,
          ).toBe(true);
        },
      );

      // --------------------------------------------------
      // 3. Verify first approver work item
      // --------------------------------------------------

      await verifyApprovalWorkItem({
        approver: firstApprover,
        role: chain[0],
        dataset: ds,
        repo,
      });

      // --------------------------------------------------
      // 4. Complete every approval level
      // --------------------------------------------------

      await walkApprovalChain({
        actors,
        requestId,
        chain,
      });

      // --------------------------------------------------
      // 5. Run provisioning maintenance tasks
      // --------------------------------------------------

      await test.step(
        'Run provisioning maintenance tasks when request is still pending after approvals',
        async () => {

          const current =
            await requester.pages.approvals
              .getRequestSummary(requestId);

          console.log(
            `[AR-016] Request ${requestId} status after all approvals: "${current.status}"`,
          );

          if (/complete/i.test(current.status)) {
            console.log(
              `[AR-016] Request ${requestId} is already complete. ` +
              `Skipping maintenance tasks.`,
            );

            return;
          }

          if (!/pending/i.test(current.status)) {
            throw new Error(
              `Unexpected status after all approvals. ` +
              `Request ID: ${requestId}, ` +
              `status: "${current.status}"`,
            );
          }

          console.log(
            `[AR-016] Request ${requestId} is still pending. ` +
            `Creating the task administrator session.`,
          );

          /*
           * Create/retrieve the administrator immediately before
           * task processing. This matches the working debug test.
           */
          const taskAdmin =
            await actors.as(env.taskAdminUsername);

          console.log(
            `[AR-016] Running maintenance tasks as ${taskAdmin.username}`,
          );

          await taskAdmin.pages.tasks
            .runProvisioningMaintenanceTasks();

          console.log(
            '[AR-016] All provisioning maintenance tasks finished.',
          );
        },
      );

      // --------------------------------------------------
      // 6. Verify final request state
      // --------------------------------------------------

      await test.step(
        'Request completes and nothing is waiting on anyone',
        async () => {

          const done =
            await requester.pages.approvals
              .waitForStatus(
                requestId,
                /Complete/i,
              );

          console.log(
            `[AR-016] Final status of request ${requestId}: ${done.status}`,
          );

          expect(
            done.items
              .map((item) => item.entitlement)
              .sort(),
            'entitlements on the completed request',
          ).toEqual(expectedEntitlements);

          expect(
            done.items.every(
              (item) => item.waitingOn === '',
            ),
            'no item should still be waiting on an approver',
          ).toBe(true);
        },
      );
    },
  );
}


// AR-007 must be outside the AR-016 test callback.
for (const c of cases('AR-007')) {
  test(
    c.name,
    c.details,
    async ({ actors, caseData, requests, repo }) => {

      const requester =
        await actors.forRole('Requester');

      const ds = caseData.ds;

      const displayName =
        repo.displayName(ds.requester);

      const requestId =
        await submitRequest2(
          requester,
          ds,
          requests,
          displayName,
        );

      console.log(
        `[AR-007] Created request: ${requestId}`,
      );
    },
  );
}