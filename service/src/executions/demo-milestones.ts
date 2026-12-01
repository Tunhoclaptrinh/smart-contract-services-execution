import type { Milestone, PendingItem } from "./milestones";

function evidence(
  subject: string,
  side: PendingItem["side"],
  state: PendingItem["state"],
): PendingItem {
  return { key: `EVENT:${subject}`, kind: "EVIDENCE", state, side, subject };
}

function approval(subject: string, state: PendingItem["state"]): PendingItem {
  return {
    key: `APPROVAL:${subject}`,
    kind: "APPROVAL",
    state,
    side: "BUYER",
    subject,
  };
}

const paymentDue: PendingItem = {
  key: "PAYMENT",
  kind: "PAYMENT",
  state: "BLOCKING",
  side: "BUYER",
  subject: null,
};

// Seed milestones evaluated by CodeCash's WORKFLOW profile and projected by pendingItems.
export const demoMilestones: Milestone[] = [
  {
    id: "MS0411",
    contractId: "CT0103",
    sequence: 1,
    type: "SIGNING",
    name: "Contract Signing",
    dueDate: "2026-09-02",
    plannedVnd: "370000000",
    status: "ELIGIBLE_FOR_PAYMENT",
    pending: [
      paymentDue,
      evidence("CONTRACT_SIGNED", "BUYER", "DONE"),
      approval("CONTRACT_OWNER", "DONE"),
      approval("FINANCE_APPROVER", "DONE"),
    ],
  },
  {
    id: "MS0412",
    contractId: "CT0103",
    sequence: 2,
    type: "DELIVERY",
    name: "Goods Delivery",
    dueDate: "2026-10-12",
    plannedVnd: "740000000",
    status: "WAITING_APPROVAL",
    pending: [
      approval("FINANCE_APPROVER", "BLOCKING"),
      evidence("DELIVERY", "SUPPLIER", "DONE"),
      evidence("INVOICE", "SUPPLIER", "DONE"),
      approval("CONTRACT_OWNER", "DONE"),
    ],
  },
  {
    id: "MS0413",
    contractId: "CT0103",
    sequence: 3,
    type: "ACCEPTANCE",
    name: "Goods Acceptance",
    dueDate: "2026-10-31",
    plannedVnd: "555000000",
    status: "WAITING_EVIDENCE",
    pending: [
      evidence("ACCEPTANCE", "BUYER", "BLOCKING"),
      approval("CONTRACT_OWNER", "WAITING"),
      approval("FINANCE_APPROVER", "WAITING"),
    ],
  },
  {
    id: "MS0414",
    contractId: "CT0103",
    sequence: 4,
    type: "WARRANTY",
    name: "Warranty Completion",
    dueDate: "2026-11-30",
    plannedVnd: "185000000",
    status: "WAITING_EVIDENCE",
    pending: [
      evidence("WARRANTY_COMPLETED", "SUPPLIER", "BLOCKING"),
      approval("CONTRACT_OWNER", "WAITING"),
      approval("FINANCE_APPROVER", "WAITING"),
    ],
  },
  {
    id: "MS0415",
    contractId: "CT0104",
    sequence: 1,
    type: "ACTIVATION",
    name: "Maintenance Activation",
    dueDate: "2026-04-29",
    plannedVnd: "288000000",
    status: "ELIGIBLE_FOR_PAYMENT",
    pending: [
      paymentDue,
      evidence("CONTRACT_SIGNED", "BUYER", "DONE"),
      evidence("SERVICE_ACTIVATED", "SUPPLIER", "DONE"),
      approval("CONTRACT_OWNER", "DONE"),
    ],
  },
  {
    id: "MS0416",
    contractId: "CT0104",
    sequence: 2,
    type: "SERVICE_COMPLETION",
    name: "Maintenance Service Completion",
    dueDate: "2026-10-11",
    plannedVnd: "480000000",
    status: "WAITING_EVIDENCE",
    pending: [
      evidence("SERVICE_COMPLETED", "SUPPLIER", "BLOCKING"),
      evidence("INVOICE", "SUPPLIER", "BLOCKING"),
      approval("CONTRACT_OWNER", "WAITING"),
    ],
  },
  {
    id: "MS0417",
    contractId: "CT0104",
    sequence: 3,
    type: "FINAL_ACCEPTANCE",
    name: "Final Maintenance Acceptance",
    dueDate: "2026-12-07",
    plannedVnd: "192000000",
    status: "WAITING_EVIDENCE",
    pending: [
      evidence("ACCEPTANCE", "BUYER", "BLOCKING"),
      approval("CONTRACT_OWNER", "WAITING"),
    ],
  },
];
