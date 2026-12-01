import type { RecordEntity } from "@sc/nest-common";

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
}

export interface MilestoneRecord extends RecordEntity, Milestone {
  organizationId?: never;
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
    pending: milestone.pending.map(({ key, kind, state, side, subject }) => ({
      key,
      kind,
      state,
      side,
      subject,
    })),
  };
}
