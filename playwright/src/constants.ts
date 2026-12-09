/**
 * UI labels shown by SailPoint. Centralised so they can be adjusted once per tenant/version
 * (Identity Security Cloud and IdentityIQ use slightly different wording).
 */
export const RequestStatus = {
  PendingApproval: 'Pending Approval',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Provisioning: 'Provisioning',
  Completed: 'Completed',
  Cancelled: 'Cancelled',
} as const;

/** Acceptable overall statuses once every approval level has approved. */
export const AFTER_FULL_APPROVAL: string[] = [
  RequestStatus.Approved,
  RequestStatus.Provisioning,
  RequestStatus.Completed,
];

/** Acceptable overall statuses when some line items were approved and some rejected. */
export const PARTIAL_OUTCOME: string[] = [
  'Partially Approved',
  'Partially Completed',
  'Completed with Errors',
  RequestStatus.Completed,
  RequestStatus.Provisioning,
];

export const Decision = {
  Approved: 'Approved',
  Rejected: 'Rejected',
} as const;

export type DecisionLabel = (typeof Decision)[keyof typeof Decision];

export const PROVISIONING_TASKS = [
  'Perform Maintenance',
  'Perform Identity Request Maintenance',
] as const;

export type ProvisioningTaskName =
  (typeof PROVISIONING_TASKS)[number];