import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  enqueue,
  newEvent,
  OUTBOX,
  Repository,
  type Actor,
  type RecordEntity,
} from "@sc/nest-common";
import { randomUUID } from "node:crypto";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { EVENTS, type DataPackEvent } from "./datapack-event";
import { canSee, ExecutionsService } from "./executions.service";
import type {
  ApprovalInput,
  DisputeResolution,
  EvidenceInput,
  ExceptionDecisionInput,
  ExceptionProposalInput,
  Invoice,
} from "./milestone-action.dto";
import {
  initializeImportedConditions,
  MILESTONES,
  type MilestoneRecord,
} from "./milestones";

type ExceptionAction =
  | {
      kind: "EXCEPTION_PROPOSED";
      eventId: string;
      note: string;
      actorName: string;
    }
  | {
      kind: "EXCEPTION_DECIDED";
      exceptionId: string;
      approved: boolean;
      note: string;
      actorName: string;
    };

type Action =
  | ExceptionAction
  | (Omit<EvidenceInput, "invoice"> & {
      kind: "EVIDENCE";
      verificationStatus: "UNVERIFIED";
      invoice?: Invoice;
    })
  | { kind: "APPROVAL"; note?: string }
  | { kind: "REJECTION"; note: string }
  | { kind: "DISPUTE_OPENED"; note: string }
  | {
      kind: "DISPUTE_RESOLVED" | "REQUEST_INFO";
      disputeId: string;
      note: string;
    };

type MilestoneEvent = RecordEntity &
  Action & {
    contractId: string;
    milestoneId: string;
    actorId: string;
    actorRole: Actor["role"];
    organizationId: string;
    origin?: never;
  };

type StoredEvent = MilestoneEvent | DataPackEvent;

function isExceptionCandidate(
  event: StoredEvent,
  milestone: MilestoneRecord,
  contract: ContractRecord,
): event is DataPackEvent {
  if (
    event.kind !== "HISTORICAL_EVIDENCE" ||
    event.milestoneId !== milestone.id
  )
    return false;
  if (event.exceptionCandidate) return true;
  // Older imports did not store the engine's flagged event IDs.
  const condition = milestone.pending.find(
    ({ kind, subject }) =>
      kind === "UNAUTHORIZED" && subject === event.eventType,
  );
  if (!condition) return false;
  const partyId =
    condition.side === "BUYER" ? contract.buyerId : contract.supplierId;
  return (
    event.organizationId !== partyId || event.actorPartyType !== condition.side
  );
}

function exceptionRequests(events: StoredEvent[], milestoneId: string) {
  const decisions = new Map(
    events.flatMap((event) =>
      event.kind === "EXCEPTION_DECIDED" && event.milestoneId === milestoneId
        ? [[event.exceptionId, event] as const]
        : [],
    ),
  );
  return events
    .flatMap((event) => {
      if (
        event.kind !== "EXCEPTION_PROPOSED" ||
        event.milestoneId !== milestoneId
      )
        return [];
      const decision = decisions.get(event.id);
      return [
        {
          id: event.id,
          eventId: event.eventId,
          reason: event.note,
          proposedBy: { userId: event.actorId, name: event.actorName },
          proposedAt: event.createdAt,
          status: decision
            ? decision.approved
              ? ("APPROVED" as const)
              : ("REJECTED" as const)
            : ("PROPOSED" as const),
          decidedBy: decision
            ? { userId: decision.actorId, name: decision.actorName }
            : null,
          decidedAt: decision?.createdAt ?? null,
          decisionNote: decision?.note ?? null,
        },
      ];
    })
    .sort((a, b) => b.proposedAt.localeCompare(a.proposedAt));
}

function isMilestoneLocked(
  milestone: MilestoneRecord,
  contract: ContractRecord,
) {
  return (
    contract.lifecycle !== "ACTIVE" ||
    ["COMPLETED", "REJECTED", "PAYMENT_REQUESTED"].includes(milestone.status)
  );
}

function applyApprovedException(
  targetEventId: string,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
) {
  const candidates = events.filter((event) =>
    isExceptionCandidate(event, milestone, contract),
  );
  const target = candidates.find((event) => event.id === targetEventId);
  if (!target) return;
  const voided = new Set(
    exceptionRequests(events, milestone.id)
      .filter(({ status }) => status === "APPROVED")
      .map(({ eventId }) => eventId),
  );
  voided.add(targetEventId);
  if (
    candidates.some(
      ({ id, eventType }) => eventType === target.eventType && !voided.has(id),
    )
  )
    return;
  const condition = milestone.pending.find(
    ({ kind, subject }) =>
      kind === "UNAUTHORIZED" && subject === target.eventType,
  );
  if (!condition) return;
  const replacement = milestone.pending.some(
    ({ kind, subject, state }) =>
      kind === "EVIDENCE" && subject === target.eventType && state === "DONE",
  );
  if (replacement) {
    milestone.pending = milestone.pending.filter((item) => item !== condition);
  } else {
    condition.kind = "EVIDENCE";
    condition.state = "BLOCKING";
  }
  if (
    milestone.status === "ON_HOLD" &&
    !milestone.pending.some(
      ({ kind, state }) =>
        state !== "DONE" && (kind === "UNAUTHORIZED" || kind === "DATA_ISSUE"),
    )
  )
    milestone.status = "PENDING_EVALUATION";
  updateMilestoneStatus(milestone);
}

type ApplyAction = (
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
  eventId: string,
) => Action;

function checkedInvoice(
  invoice: Invoice | undefined,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
): Invoice {
  if (
    !invoice ||
    BigInt(invoice.netVnd) + BigInt(invoice.vatVnd) !==
      BigInt(invoice.amountVnd)
  ) {
    throw new UnprocessableEntityException("INVOICE_INVALID");
  }
  if (invoice.amountVnd !== milestone.plannedVnd)
    throw new UnprocessableEntityException("INVOICE_AMOUNT_MISMATCH");

  const normalized = {
    ...invoice,
    sellerTaxCode: invoice.sellerTaxCode.trim(),
    buyerTaxCode: invoice.buyerTaxCode.trim(),
    symbol: invoice.symbol.trim(),
    number: invoice.number.trim(),
  };
  const sellerTaxCode = contract.snapshot?.parties.supplier.taxCode;
  if (sellerTaxCode && sellerTaxCode !== normalized.sellerTaxCode)
    throw new UnprocessableEntityException("INVOICE_SELLER_MISMATCH");
  const signedAt = contract.snapshot?.document.sealedAt.slice(0, 10);
  if (signedAt && invoice.issueDate < signedAt)
    throw new UnprocessableEntityException("INVOICE_BEFORE_SIGNING");
  if (invoice.issueDate > new Date().toISOString().slice(0, 10))
    throw new UnprocessableEntityException("INVOICE_DATE_FUTURE");

  if (
    events.some(
      (event) =>
        event.kind === "EVIDENCE" &&
        event.invoice?.sellerTaxCode === normalized.sellerTaxCode &&
        event.invoice.symbol === normalized.symbol &&
        event.invoice.number === normalized.number,
    )
  ) {
    throw new ConflictException("INVOICE_DUPLICATE");
  }
  return normalized;
}

function updateMilestoneStatus(milestone: MilestoneRecord) {
  const remaining = milestone.pending.filter(({ state }) => state !== "DONE");
  if (
    remaining.some(({ kind }) => kind === "DISPUTE" || kind === "UNAUTHORIZED")
  ) {
    milestone.status = "ON_HOLD";
    return;
  }
  if (milestone.status === "ON_HOLD") return;
  if (remaining.some(({ kind }) => kind === "REJECTION")) {
    milestone.status = "PENDING_EVALUATION";
    return;
  }
  const needsEvidence = remaining.some(
    ({ kind }) =>
      kind === "EVIDENCE" || kind === "UNAUTHORIZED" || kind === "DATA_ISSUE",
  );
  const approvals = remaining.filter(({ kind }) => kind === "APPROVAL");
  for (const approval of approvals) {
    approval.state = needsEvidence ? "WAITING" : "BLOCKING";
  }
  milestone.pending = milestone.pending.filter(
    ({ kind }) => kind !== "PAYMENT",
  );
  // Recording evidence and approvals only completes data collection. Decision owns payment eligibility.
  milestone.status = needsEvidence
    ? "WAITING_EVIDENCE"
    : approvals.length
      ? "WAITING_APPROVAL"
      : "PENDING_EVALUATION";
}

function disputePending(eventId: string) {
  return `DISPUTE:${eventId}`;
}

@Injectable()
export class MilestoneActionsService {
  constructor(
    @Inject(Repository) private readonly repository: Repository,
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
  ) {}

  submitEvidence(actor: Actor, id: string, input: EvidenceInput) {
    return this.record(actor, id, (milestone, contract, events) => {
      const { invoice, ...evidence } = input;
      const condition = milestone.pending.find(
        ({ kind, subject }) =>
          (kind === "EVIDENCE" || kind === "UNAUTHORIZED") &&
          subject === input.eventType,
      );
      const requiredRole =
        condition?.side === "SUPPLIER" ? "SUPPLIER" : "LEGAL_REVIEWER";
      if (!condition || actor.role !== requiredRole)
        throw new ForbiddenException("NOT_AUTHORIZED_PARTY");
      if (
        condition.state === "DONE" ||
        events.some(
          (event) =>
            event.kind === "EVIDENCE" &&
            event.milestoneId === id &&
            (event.sha256 === input.sha256 ||
              event.eventType === input.eventType),
        )
      ) {
        throw new ConflictException("DUPLICATE_EVIDENCE");
      }
      const action: Action = {
        ...evidence,
        kind: "EVIDENCE",
        verificationStatus: "UNVERIFIED",
      };
      if (input.eventType === "INVOICE")
        action.invoice = checkedInvoice(invoice, milestone, contract, events);
      if (condition.kind === "UNAUTHORIZED") {
        const voided = new Set(
          exceptionRequests(events, id)
            .filter(({ status }) => status === "APPROVED")
            .map(({ eventId }) => eventId),
        );
        if (
          events.some(
            (event) =>
              isExceptionCandidate(event, milestone, contract) &&
              event.eventType === input.eventType &&
              !voided.has(event.id),
          )
        ) {
          milestone.pending.push({
            ...condition,
            key: `UNAUTHORIZED:${input.eventType}`,
          });
        } else if (milestone.status === "ON_HOLD") {
          milestone.status = "PENDING_EVALUATION";
        }
      }
      condition.kind = "EVIDENCE";
      condition.state = "DONE";
      return action;
    });
  }

  approve(actor: Actor, id: string, input: ApprovalInput) {
    return this.record(actor, id, (milestone, contract) => {
      const condition = milestone.pending.find(
        ({ kind, subject, side }) =>
          kind === "APPROVAL" && subject === actor.role && side === "BUYER",
      );
      if (!condition || actor.organizationId !== contract.buyerId)
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      if (condition.state === "DONE")
        throw new ConflictException("ALREADY_APPROVED_BY_ROLE");
      if (
        condition.state !== "BLOCKING" ||
        milestone.status !== "WAITING_APPROVAL"
      )
        throw new ConflictException("MILESTONE_NOT_READY");
      condition.state = "DONE";
      const note = input.note?.trim();
      return { kind: "APPROVAL", ...(note ? { note } : {}) };
    });
  }

  reject(actor: Actor, id: string, note: string) {
    return this.record(actor, id, (milestone, contract, events) => {
      if (
        actor.organizationId !== contract.buyerId ||
        ![
          "CONTRACT_OWNER",
          "FINANCE_APPROVER",
          "SECONDARY_APPROVER",
          "LEGAL_REVIEWER",
        ].includes(actor.role)
      )
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      if (
        events.some(
          (event) =>
            event.kind === "REJECTION" &&
            event.milestoneId === id &&
            event.actorId === actor.id,
        )
      )
        throw new ConflictException("ALREADY_VOTED");
      milestone.pending.push({
        key: `REJECTION:${actor.id}`,
        kind: "REJECTION",
        state: "BLOCKING",
        side: "BUYER",
        subject: actor.role,
      });
      return { kind: "REJECTION", note: note.trim() };
    });
  }

  async listEvidence(actor: Actor, id: string) {
    await this.executions.readMilestone(actor, id);
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    return events.flatMap((event) =>
      event.milestoneId === id && event.kind === "EVIDENCE"
        ? [
            {
              id: event.id,
              eventType: event.eventType,
              fileName: event.fileName,
              sha256: event.sha256,
              submittedAt: event.createdAt,
              verificationStatus: event.verificationStatus,
              invoice: event.invoice,
            },
          ]
        : [],
    );
  }

  async history(actor: Actor, id: string) {
    await this.executions.readMilestone(actor, id);
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    return events
      .filter((event) => event.milestoneId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((event) => ({
        id: event.id,
        kind: event.kind === "HISTORICAL_EVIDENCE" ? "EVIDENCE" : event.kind,
        at: event.createdAt,
        ...(event.origin === "DATA_PACK"
          ? {
              eventType: event.eventType,
              eventStatus: event.eventStatus,
              documentId: event.documentId,
              note: [event.eventType, event.documentId, event.note]
                .filter(Boolean)
                .join(" · "),
            }
          : "note" in event && { note: event.note }),
      }));
  }

  async listDisputes(actor: Actor, id: string) {
    await this.executions.readMilestone(actor, id);
    const events = (
      (await this.repository.list(EVENTS)) as StoredEvent[]
    ).filter((event) => event.milestoneId === id);
    return events.flatMap((event) =>
      event.kind === "DISPUTE_OPENED"
        ? [
            {
              id: event.id,
              note: event.note,
              openedAt: event.createdAt,
              status: events.some(
                (item) =>
                  item.kind === "DISPUTE_RESOLVED" &&
                  item.disputeId === event.id,
              )
                ? "RESOLVED"
                : "OPEN",
              history: events.flatMap((item) =>
                (item.kind === "DISPUTE_RESOLVED" ||
                  item.kind === "REQUEST_INFO") &&
                item.disputeId === event.id
                  ? [{ kind: item.kind, note: item.note, at: item.createdAt }]
                  : [],
              ),
            },
          ]
        : [],
    );
  }

  openDispute(actor: Actor, id: string, note: string) {
    return this.record(actor, id, (milestone, _contract, _events, eventId) => {
      if (
        !["CONTRACT_OWNER", "LEGAL_REVIEWER", "SUPPLIER"].includes(actor.role)
      )
        throw new ForbiddenException("CANNOT_OPEN_DISPUTE");
      if (
        milestone.pending.some(
          ({ kind, state }) => kind === "DISPUTE" && state !== "DONE",
        )
      )
        throw new ConflictException("DISPUTE_ALREADY_OPEN");
      milestone.pending.push({
        key: disputePending(eventId),
        kind: "DISPUTE",
        state: "BLOCKING",
        side: "BUYER",
        subject: null,
      });
      return { kind: "DISPUTE_OPENED", note: note.trim() };
    });
  }

  async resolveDispute(
    actor: Actor,
    disputeId: string,
    input: DisputeResolution,
  ) {
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    const dispute = events.find(
      (event) => event.id === disputeId && event.kind === "DISPUTE_OPENED",
    );
    if (!dispute) throw new NotFoundException("DISPUTE_NOT_FOUND");
    return this.record(actor, dispute.milestoneId, (milestone, contract) => {
      if (
        actor.organizationId !== contract.buyerId ||
        !["CONTRACT_OWNER", "LEGAL_REVIEWER"].includes(actor.role)
      )
        throw new ForbiddenException("CANNOT_RESOLVE_DISPUTE");
      const condition = milestone.pending.find(
        ({ key }) => key === disputePending(disputeId),
      );
      if (!condition || condition.state === "DONE")
        throw new ConflictException("DISPUTE_NOT_OPEN");
      const note = input.note.trim();
      if (input.option === "REQUEST_INFO")
        return { kind: "REQUEST_INFO", disputeId, note };
      condition.state = "DONE";
      milestone.status = "PENDING_EVALUATION";
      return { kind: "DISPUTE_RESOLVED", disputeId, note };
    });
  }

  async listExceptions(actor: Actor, id: string) {
    const { milestone, contract } = await this.executions.readMilestone(
      actor,
      id,
    );
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    const requests = exceptionRequests(events, id);
    const requested = new Set(
      requests
        .filter(({ status }) => status !== "REJECTED")
        .map(({ eventId }) => eventId),
    );
    const candidates = events.flatMap((event) =>
      isExceptionCandidate(event, milestone, contract) &&
      !requested.has(event.id)
        ? [
            {
              id: event.id,
              eventType: event.eventType,
              documentId: event.documentId,
            },
          ]
        : [],
    );
    const canAct =
      !isMilestoneLocked(milestone, contract) &&
      actor.organizationId === contract.buyerId;
    return {
      requests,
      candidates,
      canPropose: canAct && actor.role === "CONTRACT_OWNER",
      canDecide: canAct && actor.role === "ADMIN_AUDITOR",
    };
  }

  proposeException(actor: Actor, id: string, input: ExceptionProposalInput) {
    return this.record(actor, id, (milestone, contract, events) => {
      if (
        actor.role !== "CONTRACT_OWNER" ||
        actor.organizationId !== contract.buyerId
      )
        throw new ForbiddenException("CONTRACT_OWNER_ONLY");
      const eventId = input.eventId.trim();
      const requests = exceptionRequests(events, id).filter(
        (item) => item.eventId === eventId,
      );
      if (requests.some(({ status }) => status === "PROPOSED"))
        throw new ConflictException("EXCEPTION_ALREADY_OPEN");
      if (
        requests.some(({ status }) => status === "APPROVED") ||
        !events.some(
          (event) =>
            event.id === eventId &&
            isExceptionCandidate(event, milestone, contract),
        )
      )
        throw new BadRequestException("EVENT_NOT_VOIDABLE");
      return {
        kind: "EXCEPTION_PROPOSED",
        eventId,
        note: input.reason.trim(),
        actorName: actor.displayName,
      };
    });
  }

  async decideException(
    actor: Actor,
    exceptionId: string,
    input: ExceptionDecisionInput,
  ) {
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    const proposal = events.find(
      (event) =>
        event.kind === "EXCEPTION_PROPOSED" && event.id === exceptionId,
    );
    if (!proposal || proposal.kind !== "EXCEPTION_PROPOSED")
      throw new NotFoundException("EXCEPTION_NOT_FOUND");
    return this.record(
      actor,
      proposal.milestoneId,
      (milestone, contract, currentEvents) => {
        if (
          actor.role !== "ADMIN_AUDITOR" ||
          actor.organizationId !== contract.buyerId
        )
          throw new ForbiddenException("BUYER_ONLY");
        if (proposal.actorId === actor.id)
          throw new ConflictException("SELF_APPROVAL_FORBIDDEN");
        if (
          currentEvents.some(
            (event) =>
              event.kind === "EXCEPTION_DECIDED" &&
              event.exceptionId === exceptionId,
          )
        )
          throw new ConflictException("EXCEPTION_ALREADY_DECIDED");
        if (input.approve)
          applyApprovedException(
            proposal.eventId,
            milestone,
            contract,
            currentEvents,
          );
        return {
          kind: "EXCEPTION_DECIDED",
          exceptionId,
          approved: input.approve,
          note: input.note?.trim() ?? "",
          actorName: actor.displayName,
        };
      },
    );
  }

  private async record(actor: Actor, id: string, apply: ApplyAction) {
    const now = new Date().toISOString();
    const metadata = { version: 1, createdAt: now, updatedAt: now };
    const { recordId: _, ...receipt } = await this.repository.transact(
      [CONTRACTS, MILESTONES, EVENTS, OUTBOX],
      (tables) => {
        const milestone = (tables[MILESTONES] as MilestoneRecord[]).find(
          (row) => row.id === id,
        );
        if (!milestone) throw new NotFoundException("MILESTONE_NOT_FOUND");
        const contract = (tables[CONTRACTS] as ContractRecord[]).find(
          (row) => row.id === milestone.contractId,
        );
        if (!contract || !canSee(contract, actor))
          throw new ForbiddenException("CONTRACT_ACCESS_DENIED");
        initializeImportedConditions(milestone, contract.snapshot);
        if (isMilestoneLocked(milestone, contract)) {
          throw new ConflictException("MILESTONE_LOCKED");
        }
        const events = tables[EVENTS] as StoredEvent[];
        const eventId = randomUUID();
        const action = apply(milestone, contract, events, eventId);
        events.push({
          ...metadata,
          ...action,
          id: eventId,
          contractId: contract.id,
          milestoneId: id,
          actorId: actor.id,
          actorRole: actor.role,
          organizationId: actor.organizationId,
        });
        if (
          action.kind !== "EXCEPTION_PROPOSED" &&
          action.kind !== "EXCEPTION_DECIDED"
        )
          updateMilestoneStatus(milestone);
        milestone.updatedAt = now;
        milestone.version++;
        if (action.kind === "EVIDENCE" || action.kind === "APPROVAL")
          enqueue(
            tables,
            newEvent({
              source: "execution",
              type:
                action.kind === "EVIDENCE"
                  ? "evidence.submitted"
                  : "approval.recorded",
              subject: { resource: MILESTONES, id },
              actor,
              data:
                action.kind === "EVIDENCE"
                  ? {
                      milestoneId: id,
                      evidenceId: eventId,
                      eventType: action.eventType,
                    }
                  : { milestoneId: id, role: actor.role },
            }),
          );
        if (
          action.kind === "DISPUTE_OPENED" ||
          action.kind === "DISPUTE_RESOLVED"
        ) {
          enqueue(
            tables,
            newEvent({
              source: "execution",
              type:
                action.kind === "DISPUTE_OPENED"
                  ? "dispute.opened"
                  : "dispute.resolved",
              subject: { resource: MILESTONES, id },
              actor,
              data: {
                milestoneId: id,
                disputeId:
                  action.kind === "DISPUTE_OPENED" ? eventId : action.disputeId,
                recipientIds: [
                  ...new Set(contract.members.map(({ userId }) => userId)),
                ],
              },
            }),
          );
        }
        return {
          id:
            action.kind === "EXCEPTION_DECIDED" ? action.exceptionId : eventId,
          recordId: eventId,
          milestoneId: id,
          status:
            action.kind === "EXCEPTION_DECIDED"
              ? action.approved
                ? "APPROVED"
                : "REJECTED"
              : milestone.status,
        };
      },
      (result) => [
        {
          ...metadata,
          id: randomUUID(),
          organizationId: actor.organizationId,
          actorId: actor.id,
          actorRole: actor.role,
          action: "RECORD_MILESTONE_EVENT",
          resource: EVENTS,
          recordId: result.recordId,
        },
      ],
    );
    return receipt;
  }
}
