import type { ContractPackageV1, RecordEntity } from "@sc/nest-common";

export const MILESTONES = "milestones";

export interface PendingItem {
  key: string;
  kind:
    | "EVIDENCE"
    | "APPROVAL"
    | "DISPUTE"
    | "REJECTION"
    | "UNAUTHORIZED"
    | "DATA_ISSUE"
    | "PAYMENT";
  state: "DONE" | "WAITING" | "BLOCKING";
  side: "BUYER" | "SUPPLIER";
  subject: string | null;
}

export interface Milestone {
  id: string;
  contractId: string;
  sequence: number;
  type: string;
  name: string;
  dueDate: string | null;
  plannedVnd: string;
  status:
    | "WAITING_EVIDENCE"
    | "WAITING_APPROVAL"
    | "ELIGIBLE_FOR_PAYMENT"
    | "PAID_WITH_PENALTY"
    | "ON_HOLD"
    | "REJECTED"
    | "PENDING_EVALUATION"
    | "PAYMENT_REQUESTED"
    | "COMPLETED";
  pending: PendingItem[];
  evaluation?: MilestoneDecision;
  payment?: {
    orderId: string;
    amountVnd: string;
    payableVnd: string;
    penaltyVnd: string;
    settledAt: string;
  };
}

export interface MilestoneDecision {
  decision: "RELEASE" | "PENALTY" | "HOLD" | "REJECT";
  reasonCode: string;
  milestoneStatus: string;
  amounts: { plannedVnd: string; penaltyVnd: string; payableVnd: string };
  evaluatedAt: string;
  evaluationId?: string;
  decisionSha256?: string;
  persisted: boolean;
}

export interface MilestoneRecord extends RecordEntity, Milestone {
  organizationId?: never;
  decision?: MilestoneDecision;
  decisionVersion?: number;
  paymentReservationId?: string;
}

const evidenceSide = new Map<string, PendingItem["side"]>([
  ["CONTRACT_SIGNED", "BUYER"],
  ["KICKOFF_CONFIRMED", "BUYER"],
  ["REQUIREMENTS_APPROVED", "BUYER"],
  ["UAT_PASSED", "BUYER"],
  ["ACCEPTANCE", "BUYER"],
  ["DELIVERY", "SUPPLIER"],
  ["INVOICE", "SUPPLIER"],
  ["GO_LIVE", "SUPPLIER"],
  ["SERVICE_ACTIVATED", "SUPPLIER"],
  ["SERVICE_COMPLETED", "SUPPLIER"],
  ["WARRANTY_COMPLETED", "SUPPLIER"],
]);

export function evidenceCondition(subject: string): PendingItem {
  const side = evidenceSide.get(subject);
  return {
    key: `EVENT:${subject}`,
    kind: side ? "EVIDENCE" : "DATA_ISSUE",
    side: side ?? "BUYER",
    subject,
    state: "BLOCKING",
  };
}

/** Seed execution work from signed terms before the first decision. Also reads old v1 imports. */
export function initializeImportedConditions(
  milestone: MilestoneRecord,
  snapshot?: ContractPackageV1,
) {
  if (milestone.pending.length || milestone.status !== "PENDING_EVALUATION")
    return;
  const terms = snapshot?.milestones.find(
    ({ sequence }) => sequence === milestone.sequence,
  );
  if (!terms) return;

  const required = [...new Set(terms.requiredEvents)];
  const needsEvidence = required.some((event) => event !== "CONTRACT_SIGNED");
  milestone.pending = [
    ...required.map((subject): PendingItem => ({
      ...evidenceCondition(subject),
      state: subject === "CONTRACT_SIGNED" ? "DONE" : "BLOCKING",
    })),
    ...[...new Set(terms.approvalRoles)].map((subject): PendingItem => ({
      key: `APPROVAL:${subject}`,
      kind: "APPROVAL",
      side: "BUYER",
      subject,
      state: needsEvidence ? "WAITING" : "BLOCKING",
    })),
  ];
  if (needsEvidence) milestone.status = "WAITING_EVIDENCE";
  else if (terms.approvalRoles.length) milestone.status = "WAITING_APPROVAL";
}

export function milestoneRow(milestone: MilestoneRecord): Milestone {
  return {
    id: milestone.id,
    contractId: milestone.contractId,
    sequence: milestone.sequence,
    type: milestone.type,
    name: milestone.name,
    dueDate: milestone.dueDate,
    plannedVnd: milestone.plannedVnd,
    status: milestone.status,
    ...(milestone.decisionVersion === milestone.version &&
      milestone.decision && { evaluation: milestone.decision }),
    ...(milestone.payment && { payment: milestone.payment }),
    pending: milestone.pending.map(({ key, kind, state, side, subject }) => ({
      key,
      kind,
      state,
      side,
      subject,
    })),
  };
}
