import { cases, expect, test } from '../../src/fixtures';
import {
    submitRequest2,
    verifyApprovalWorkItem,
    expectHistory,
    walkApprovalChain,
} from '../../src/flows/requestFlows';
import { AFTER_FULL_APPROVAL, Decision, PARTIAL_OUTCOME, RequestStatus } from '../../src/constants';

for (const c of cases('AR-010')) // AR-010
    test(
        c.name,
        c.details,
        async ({ actors, caseData, requests, repo, env }) => {

            test.setTimeout(
                env.timeouts.test +
                env.timeouts.provisioning * 4,
            );

            const chain =
                repo.approvalChainForDataset(caseData.ds);

            const displayName =
                repo.displayName(caseData.ds.requester);


            expect(
                chain.length,
                `Approval chain for ${caseData.ds.items[0].application} in Excel`,
            ).toBeGreaterThanOrEqual(2);

            const requester =
                await actors.forRole('Requester');

            const requestId = await submitRequest2(
                requester,
                caseData.ds,
                requests,
                displayName,
            );

            console.log(
                `[AR-010] Created request: ${requestId}`,
            );

            // Complete all configured approval levels
            const result =
                await walkApprovalChain({
                    actors,
                    requestId,
                    chain,
                });

            // Run SailPoint background maintenance tasks
            await test.step(
                'Run provisioning maintenance tasks after approvals',
                async () => {

                    const taskAdmin =
                        await actors.as(env.taskAdminUsername);

                    console.log(
                        `[AR-010] Running maintenance tasks as ${taskAdmin.username}`,
                    );

                    await taskAdmin.pages.tasks
                        .runProvisioningMaintenanceTasks();

                    console.log(
                        '[AR-010] All provisioning maintenance tasks finished',
                    );
                },
            );

            // Verify request after background processing
            // Verify final request status using the same working
            // Access Requests implementation used by AR-016
            const done =
                await requester.pages.approvals.waitForStatus(
                    requestId,
                    /Complete/i,
                );

            console.log(
                `[AR-010] Final status of request ${requestId}: ${done.status}`,
            );

            // Verify approval history
            //await expectHistory(
            //   requester,
            //   repo,
            //   requestId,
             //   result,
            //);
        },
    );