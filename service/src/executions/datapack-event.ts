import type { RecordEntity } from "@sc/nest-common";

export const EVENTS = "events";

export interface DataPackEvent extends RecordEntity {
  origin: "DATA_PACK";
  kind:
    | "HISTORICAL_EVIDENCE"
    | "APPROVAL"
    | "REJECTION"
    | "DISPUTE_OPENED"
    | "DISPUTE_RESOLVED";
  contractId: string;
  milestoneId: string;
  organizationId: string;
  actorId: string;
  actorRole: string;
  actorPartyType: string;
  eventType: string;
  eventStatus: string;
  eventSource: string;
  exceptionCandidate?: true;
  sequence: number;
  documentId: string | null;
  amountVnd: string | null;
  referenceEventId: string | null;
  disputeId?: string;
  note: string;
}
