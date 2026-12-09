import { cases, expect, test } from '../../src/fixtures';

import {
  submitRequest2,
} from '../../src/flows/requestFlows';

for (const c of cases('AR-003')) {
  test(
    c.name,
    c.details,
    async ({ actors, caseData, requests, repo, env }) => {

      test.setTimeout(
        env.timeouts.test +
        env.timeouts.provisioning * 4,
      );

      // --------------------------------------------------
      // 1. Load test data
      // --------------------------------------------------

      const ds = caseData.ds;

      const chain = repo.approvalChainForDataset(ds);

      const displayName = repo.displayName(ds.beneficiary);

      const expectedEntitlements = ds.items
        .map((item) => item.entitlement)
        .sort();

      expect(
        chain.length,
        'AR-003 should have an approval chain',
      ).toBeGreaterThan(0);

      expect(
        chain[0],
        'First approval level must be Manager',
      ).toBe('Manager');

      console.log(
        '[AR-003] Expected entitlements:',
        expectedEntitlements,
      );

      // --------------------------------------------------
      // 2. Resolve requester and manager
      // --------------------------------------------------

      const requester = await actors.forRole('Requester');

      const manager = await actors.forRole('Manager');

      console.log(
        `[AR-003] Requester: ${requester.username}`,
      );

      console.log(
        `[AR-003] Manager: ${manager.username}`,
      );

      /*
       * This test requires the requester to be the
       * configured Manager of the beneficiary.
       */
      expect(
        requester.username.toLowerCase(),
        'Requester must be the beneficiary Manager',
      ).toBe(manager.username.toLowerCase());

      // --------------------------------------------------
      // 3. Submit access request
      // --------------------------------------------------

      const requestId = await submitRequest2(
        requester,
        ds,
        requests,
        displayName,
      );

      console.log(
        `[AR-003] Created request: ${requestId}`,
      );

      // --------------------------------------------------
      // 4. Verify Manager auto-approval
      // --------------------------------------------------

      await test.step(
        'Verify Manager approval is automatically bypassed',
        async () => {

          const current =
            await requester.pages.approvals.getRequestSummary(
              requestId,
            );

          console.log(
            `[AR-003] Request ${requestId} status: ${current.status}`,
          );

          expect(
            current.items
              .map((item) => item.entitlement)
              .sort(),
            'Requested entitlements',
          ).toEqual(expectedEntitlements);

          /*
           * Manager self-approval should not generate
           * a pending approval for the same Manager.
           */
          const waitingOnManager = current.items.some(
            (item) =>
              item.waitingOn
                .toLowerCase()
                .includes(
                  manager.displayName.toLowerCase(),
                ),
          );

          expect(
            waitingOnManager,
            'Request should not be waiting on the Manager',
          ).toBe(false);

          console.log(
            '[AR-003] Manager self-approval validation passed',
          );
        },
      );

      // --------------------------------------------------
      // 5. Run provisioning maintenance tasks
      // --------------------------------------------------

      await test.step(
        'Run provisioning maintenance tasks',
        async () => {

          const current =
            await requester.pages.approvals.getRequestSummary(
              requestId,
            );

          if (/complete/i.test(current.status)) {
            console.log(
              `[AR-003] Request ${requestId} already complete. ` +
              'Skipping maintenance tasks.',
            );

            return;
          }

          expect(
            current.status,
            'Request should be pending or provisioning',
          ).toMatch(/pending|provisioning|waiting/i);

          console.log(
            `[AR-003] Request ${requestId} requires maintenance processing`,
          );

          // Create admin session only when required.
          const taskAdmin = await actors.as(
            env.taskAdminUsername,
          );

          console.log(
            `[AR-003] Running maintenance tasks as ${taskAdmin.username}`,
          );

          await taskAdmin.pages.tasks
            .runProvisioningMaintenanceTasks();

          console.log(
            '[AR-003] Provisioning maintenance tasks finished',
          );
        },
      );

      // --------------------------------------------------
      // 6. Verify final request completion
      // --------------------------------------------------

      await test.step(
        'Verify request completes successfully',
        async () => {

          const done =
            await requester.pages.approvals.waitForStatus(
              requestId,
              /Complete/i,
            );

          console.log(
            `[AR-003] Final request status: ${done.status}`,
          );

          expect(
            done.items
              .map((item) => item.entitlement)
              .sort(),
            'Completed request entitlements',
          ).toEqual(expectedEntitlements);

          expect(
            done.items.every(
              (item) => item.waitingOn === '',
            ),
            'No entitlement should be waiting on approval',
          ).toBe(true);

          console.log(
            `[AR-003] Request ${requestId} completed successfully`,
          );
        },
      );
    },
  );
}