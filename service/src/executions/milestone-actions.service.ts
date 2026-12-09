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
  consume,
  newEvent,
  OUTBOX,
  Repository,
  runList,
  ServiceClient,
  type Actor,
  type EventEnvelope,
  type ListSpec,
  type RecordEntity,
} from "@sc/nest-common";
import type { EventBus } from "@sc/nest-common";
import { randomUUID } from "node:crypto";
import { businessDate } from "./business-date";
import {
  finishAcceptance,
  openAcceptance,
  type AcceptanceRequest,
} from "./acceptance";
import {
  ACCEPTANCE_REQUESTS,
  CONTRACTS,
  contractRow,
  type ContractRecord,
} from "./contracts";
import { EVENTS, type DataPackEvent } from "./datapack-event";
import { canSee, ExecutionsService } from "./executions.service";
import type {
  ApprovalInput,
  DisputeResolution,
  EvidenceInput,
  ExceptionDecisionInput,
  ExceptionListQuery,
  ExceptionProposalInput,
  Invoice,
} from "./milestone-action.dto";
import {
  initializeImportedConditions,
  MILESTONES,
  milestoneRow,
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

type EvidenceDocument = {
  id: string;
  name: string;
  sha256: string;
  size: number;
  mediaType: string;
  contractId: string;
  evidence: {
    milestoneId: string;
    eventType: string;
    signerId: string;
    signerName: string;
  };
};

type Action =
  | ExceptionAction
  | (Omit<EvidenceInput, "invoice"> & {
      kind: "EVIDENCE";
      verificationStatus: "UNVERIFIED" | "VERIFYING";
      size?: number;
      signedBy?: string;
      effectiveAt?: string;
      acceptanceRequestId?: string;
      acceptanceFiledBy?: string;
      invoice?: Invoice;
    })
  | {
      kind: "EVIDENCE_CHECKED";
      evidenceId: string;
      verificationId: string;
      accepted: boolean;
      reason?: string;
    }
  | { kind: "APPROVAL"; note?: string }
  | { kind: "APPROVAL_INFO_REQUESTED"; note: string }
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

export type StoredEvent = MilestoneEvent | DataPackEvent;

export function evidenceChecks(events: StoredEvent[]) {
  return new Map(
    events.flatMap((event) =>
      event.kind === "EVIDENCE_CHECKED"
        ? [[event.evidenceId, event] as const]
        : [],
    ),
  );
}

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
    [
      "COMPLETED",
      "PAID_WITH_PENALTY",
      "REJECTED",
      "PAYMENT_REQUESTED",
    ].includes(milestone.status)
  );
}

function exceptionWorkspace(
  actor: Actor,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
) {
  const requests = exceptionRequests(events, milestone.id);
  const requested = new Set(
    requests
      .filter(({ status }) => status !== "REJECTED")
      .map(({ eventId }) => eventId),
  );
  const candidates = events.flatMap((event) =>
    isExceptionCandidate(event, milestone, contract) && !requested.has(event.id)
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

function exceptionQueueRow(
  actor: Actor,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
) {
  const workspace = exceptionWorkspace(actor, milestone, contract, events);
  const milestoneView = milestoneRow(milestone);
  const evaluation = milestoneView.evaluation ?? null;
  const blocking = milestone.pending.filter(
    ({ state }) => state === "BLOCKING",
  );
  const unresolved =
    contract.origin === "DATA_PACK" &&
    blocking.some(
      ({ kind, key }) => kind === "DATA_ISSUE" && key === "DATA_ISSUE",
    );
  const unauthorized = blocking.some(({ kind }) => kind === "UNAUTHORIZED");
  const reasonCode =
    evaluation?.reasonCode ??
    (unauthorized
      ? "UNAUTHORIZED_EVENT"
      : unresolved
        ? "UNRESOLVED_CONDITION"
        : null);
  if (
    !workspace.requests.length &&
    !workspace.candidates.length &&
    reasonCode !== "UNAUTHORIZED_EVENT" &&
    reasonCode !== "UNRESOLVED_CONDITION"
  )
    return null;
  const state = workspace.requests.some(({ status }) => status === "PROPOSED")
    ? "PROPOSED"
    : workspace.requests.length && !workspace.candidates.length
      ? "DECIDED"
      : "OPEN";
  return {
    contract: contractRow(contract),
    milestone: milestoneView,
    evaluation,
    reasonCode,
    state,
    ...workspace,
  };
}

type ExceptionQueueRow = NonNullable<ReturnType<typeof exceptionQueueRow>>;
const exceptionList: ListSpec<ExceptionQueueRow> = {
  fields: {
    milestone: { value: (row) => row.milestone.id, sort: true },
    state: { value: (row) => row.state, filter: "eq", facet: true },
  },
  defaultSort: { by: "milestone", order: "asc" },
  search: ({ contract, milestone, requests, candidates }) => [
    contract.id,
    contract.code,
    contract.title,
    contract.buyer.name,
    contract.supplier.name,
    milestone.id,
    milestone.name,
    ...requests.flatMap(({ id, eventId }) => [id, eventId]),
    ...candidates.flatMap(({ id, documentId }) => [id, documentId]),
  ],
};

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
  const sealedAt = contract.snapshot?.document.sealedAt;
  const signedAt = sealedAt ? businessDate(new Date(sealedAt)) : undefined;
  if (signedAt && invoice.issueDate < signedAt)
    throw new UnprocessableEntityException("INVOICE_BEFORE_SIGNING");
  if (invoice.issueDate > businessDate(new Date()))
    throw new UnprocessableEntityException("INVOICE_DATE_FUTURE");

  const checks = evidenceChecks(events);
  if (
    events.some(
      (event) =>
        event.kind === "EVIDENCE" &&
        checks.get(event.id)?.accepted !== false &&
        (event.milestoneId !== milestone.id ||
          event.documentId ||
          process.env.EXECUTION_REQUIRE_EVIDENCE_FILES !== "true") &&
        event.invoice?.sellerTaxCode === normalized.sellerTaxCode &&
        event.invoice.symbol === normalized.symbol &&
        event.invoice.number === normalized.number,
    )
  ) {
    throw new ConflictException("INVOICE_DUPLICATE");
  }
  return normalized;
}

export function updateMilestoneStatus(milestone: MilestoneRecord) {
  const remaining = milestone.pending.filter(({ state }) => state !== "DONE");
  if (
    remaining.some(({ kind }) => kind === "DISPUTE" || kind === "UNAUTHORIZED")
  ) {
    milestone.status = "ON_HOLD";
    return;
  }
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

/**
 * BR-A07 at run time: whoever carries out a milestone, by the duties both parties signed or by
 * having submitted its evidence, does not approve it. The draft check alone leaves room for a
 * second account with the approver's role.
 */
function carriesOut(
  actor: Actor,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: StoredEvent[],
) {
  return (
    !!contract.snapshot?.members.some(
      (member) =>
        member.userId === actor.id &&
        member.duty === "EXECUTOR" &&
        member.milestones?.includes(milestone.sequence),
    ) ||
    events.some(
      (event) =>
        event.kind === "EVIDENCE" &&
        event.milestoneId === milestone.id &&
        "actorId" in event &&
        event.actorId === actor.id,
    )
  );
}

@Injectable()
export class MilestoneActionsService {
  constructor(
    @Inject(Repository) private readonly repository: Repository,
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
  ) {}

  subscribeVerification(bus: EventBus) {
    return consume(bus, this.repository, {
      queue: "execution.evidence-verifications",
      types: ["evidence.verified", "evidence.rejected"],
      handle: (event) => this.applyVerification(event),
    });
  }

  private async applyVerification(event: EventEnvelope) {
    const { evidenceId, verificationId, reason } = event.data;
    if (
      event.source !== "signing" ||
      typeof evidenceId !== "string" ||
      typeof verificationId !== "string"
    )
      return;
    const accepted = event.type === "evidence.verified";
    const now = new Date().toISOString();
    await this.repository.transact(
      [EVENTS, MILESTONES, ACCEPTANCE_REQUESTS],
      (tables) => {
        const events = tables[EVENTS] as StoredEvent[];
        const evidence = events.find(({ id }) => id === evidenceId);
        if (
          evidence?.kind !== "EVIDENCE" ||
          evidence.verificationStatus !== "VERIFYING" ||
          evidence.organizationId !== event.organizationId ||
          evidenceChecks(events).has(evidenceId)
        )
          return undefined;
        const milestone = (tables[MILESTONES] as MilestoneRecord[]).find(
          ({ id }) => id === evidence.milestoneId,
        );
        if (!milestone) return undefined;
        const condition = milestone.pending.find(
          ({ kind, subject }) =>
            kind === "EVIDENCE" && subject === evidence.eventType,
        );
        if (condition?.state === "WAITING") {
          condition.state = accepted ? "DONE" : "BLOCKING";
          milestone.updatedAt = now;
          milestone.version++;
          updateMilestoneStatus(milestone);
        }
        events.push({
          id: event.id,
          version: 1,
          createdAt: now,
          updatedAt: now,
          kind: "EVIDENCE_CHECKED",
          milestoneId: milestone.id,
          contractId: evidence.contractId,
          organizationId: evidence.organizationId,
          actorId: evidence.actorId,
          actorRole: evidence.actorRole,
          evidenceId,
          verificationId,
          accepted,
          ...(typeof reason === "string" && { reason }),
        });
        const request =
          accepted && evidence.acceptanceRequestId
            ? (tables[ACCEPTANCE_REQUESTS] as AcceptanceRequest[]).find(
                (item) =>
                  item.id === evidence.acceptanceRequestId &&
                  item.state === "OPEN",
              )
            : undefined;
        let confirmed: string | undefined;
        if (request) {
          request.eventIds.push(evidenceId);
          request.updatedAt = now;
          request.version++;
          const done = request.eventTypes.every((type) =>
            milestone.pending.some(
              ({ kind, state, subject }) =>
                kind === "EVIDENCE" && state === "DONE" && subject === type,
            ),
          );
          if (done) {
            finishAcceptance(
              request,
              "CONFIRMED",
              {
                id: evidence.actorId,
                name: evidence.acceptanceFiledBy ?? evidence.actorId,
              },
              now,
              null,
            );
            confirmed = request.id;
          }
        }
        return { evidence, confirmed };
      },
      (result) =>
        result
          ? [
              {
                id: randomUUID(),
                version: 1,
                createdAt: now,
                updatedAt: now,
                resource: EVENTS,
                recordId: result.evidence.id,
                organizationId: result.evidence.organizationId,
                action: accepted ? "VERIFY_EVIDENCE" : "REJECT_EVIDENCE",
                verificationId,
                requestId: event.requestId,
              },
              ...(result.confirmed
                ? [
                    {
                      id: randomUUID(),
                      version: 1,
                      createdAt: now,
                      updatedAt: now,
                      resource: ACCEPTANCE_REQUESTS,
                      recordId: result.confirmed,
                      organizationId: result.evidence.organizationId,
                      action: "CONFIRM_ACCEPTANCE",
                      actorId: result.evidence.actorId,
                    },
                  ]
                : []),
            ]
          : [],
    );
  }

  async authorizeEvidenceUpload(actor: Actor, id: string, eventType: string) {
    const { milestone, contract } = await this.executions.readMilestone(
      actor,
      id,
    );
    if (contract.lifecycle !== "ACTIVE")
      throw new ConflictException("CONTRACT_CLOSED");
    if (isMilestoneLocked(milestone, contract))
      throw new ConflictException("MILESTONE_LOCKED");
    const required = this.uploadConditions(actor, milestone, contract);
    if (
      eventType === "OTHER"
        ? !required.length
        : !required.some(({ subject }) => subject === eventType)
    )
      throw new ForbiddenException("NOT_AUTHORIZED_PARTY");
    return { contractId: contract.id };
  }

  private uploadConditions(
    actor: Actor,
    milestone: MilestoneRecord,
    contract: ContractRecord,
  ) {
    const side =
      actor.role === "SUPPLIER" && actor.organizationId === contract.supplierId
        ? "SUPPLIER"
        : actor.role === "LEGAL_REVIEWER" &&
            actor.organizationId === contract.buyerId
          ? "BUYER"
          : null;
    return milestone.pending.filter(
      (item) =>
        item.side === side &&
        (item.kind === "EVIDENCE" || item.kind === "UNAUTHORIZED") &&
        item.state === "BLOCKING",
    );
  }

  private async storedEvidence(
    actor: Actor,
    id: string,
    input: EvidenceInput,
    token?: string,
  ) {
    if (!input.documentId) {
      if (process.env.EXECUTION_REQUIRE_EVIDENCE_FILES === "true")
        throw new BadRequestException("EVIDENCE_FILE_REQUIRED");
      return undefined;
    }
    const scope = await this.authorizeEvidenceUpload(
      actor,
      id,
      input.eventType,
    );
    const document = await ServiceClient.fromEnv(
      "signing",
    ).get<EvidenceDocument>(
      `/documents/${encodeURIComponent(input.documentId)}/evidence-upload`,
      { token },
    );
    if (
      document.id !== input.documentId ||
      document.sha256 !== input.sha256 ||
      document.contractId !== scope.contractId ||
      document.evidence?.milestoneId !== id ||
      document.evidence.eventType !== input.eventType ||
      document.evidence.signerId !== actor.id
    )
      throw new ConflictException("EVIDENCE_DOCUMENT_MISMATCH");
    return document;
  }

  async submitEvidence(
    actor: Actor,
    id: string,
    input: EvidenceInput,
    token?: string,
  ) {
    const [receipt] = await this.submitEvidenceItems(actor, id, [input], token);
    return receipt;
  }

  async submitEvidenceBatch(
    actor: Actor,
    id: string,
    items: EvidenceInput[],
    token?: string,
  ) {
    const receipts = await this.submitEvidenceItems(actor, id, items, token);
    return { ids: receipts.map(({ id }) => id), milestoneId: id };
  }

  private async submitEvidenceItems(
    actor: Actor,
    id: string,
    items: EvidenceInput[],
    token?: string,
  ) {
    const documents = await Promise.all(
      items.map((input) => this.storedEvidence(actor, id, input, token)),
    );
    const submitted = new Set(items.map(({ eventType }) => eventType));
    return this.recordMany(
      actor,
      id,
      items.map((input, index) =>
        this.evidenceAction(actor, id, input, documents[index]),
      ),
      documents.some(Boolean)
        ? (milestone, contract) => {
            const pending = this.uploadConditions(actor, milestone, contract);
            if (
              !pending.length ||
              pending.some(({ subject }) => !subject || !submitted.has(subject))
            )
              throw new BadRequestException("EVIDENCE_INCOMPLETE");
          }
        : undefined,
    );
  }

  private evidenceAction(
    actor: Actor,
    id: string,
    input: EvidenceInput,
    document?: EvidenceDocument,
  ): ApplyAction {
    return (milestone, contract, events) => {
      const { invoice, ...evidence } = input;
      const condition = milestone.pending.find(
        ({ kind, subject }) =>
          (kind === "EVIDENCE" || kind === "UNAUTHORIZED") &&
          subject === input.eventType,
      );
      const requiredRole =
        condition?.side === "SUPPLIER" ? "SUPPLIER" : "LEGAL_REVIEWER";
      const submittingParty =
        condition?.side === "SUPPLIER" ? contract.supplierId : contract.buyerId;
      const supporting = input.eventType === "OTHER" && !!document;
      const checks = evidenceChecks(events);
      if (
        !supporting &&
        (!condition ||
          actor.role !== requiredRole ||
          actor.organizationId !== submittingParty)
      )
        throw new ForbiddenException("NOT_AUTHORIZED_PARTY");
      if (
        condition?.state === "DONE" ||
        condition?.state === "WAITING" ||
        events.some(
          (event) =>
            event.kind === "EVIDENCE" &&
            event.milestoneId === id &&
            (event.documentId || !document) &&
            checks.get(event.id)?.accepted !== false &&
            (event.sha256 === input.sha256 ||
              (!supporting && event.eventType === input.eventType)),
        )
      ) {
        throw new ConflictException("DUPLICATE_EVIDENCE");
      }
      const action: Action = {
        ...evidence,
        kind: "EVIDENCE",
        verificationStatus: document ? "VERIFYING" : "UNVERIFIED",
        ...(document && {
          fileName: document.name,
          size: document.size,
          mediaType: document.mediaType,
          signedBy: document.evidence.signerName,
        }),
      };
      if (input.eventType === "INVOICE")
        action.invoice = checkedInvoice(invoice, milestone, contract, events);
      if (condition?.kind === "UNAUTHORIZED") {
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
      if (condition) {
        condition.kind = "EVIDENCE";
        condition.state = document ? "WAITING" : "DONE";
      }
      return action;
    };
  }

  approve(actor: Actor, id: string, input: ApprovalInput) {
    return this.record(actor, id, (milestone, contract, events) => {
      const condition = milestone.pending.find(
        ({ kind, subject, side }) =>
          kind === "APPROVAL" && subject === actor.role && side === "BUYER",
      );
      if (!condition || actor.organizationId !== contract.buyerId)
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      if (condition.state === "DONE")
        throw new ConflictException("ALREADY_APPROVED_BY_ROLE");
      if (carriesOut(actor, milestone, contract, events))
        throw new ConflictException("SELF_APPROVAL_FORBIDDEN");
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

  requestApprovalInfo(actor: Actor, id: string, note: string) {
    return this.record(actor, id, (_milestone, contract) => {
      if (
        contract.buyerId !== actor.organizationId ||
        !["CONTRACT_OWNER", "FINANCE_APPROVER", "SECONDARY_APPROVER"].includes(
          actor.role,
        )
      ) {
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      }
      return { kind: "APPROVAL_INFO_REQUESTED", note: note.trim() };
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
    const checks = evidenceChecks(events);
    return events.flatMap((event) =>
      event.milestoneId === id && event.kind === "EVIDENCE"
        ? [
            {
              id: event.id,
              eventType: event.eventType,
              fileName: event.fileName,
              sha256: event.sha256,
              submittedAt: event.createdAt,
              verificationStatus: checks.has(event.id)
                ? checks.get(event.id)?.accepted
                  ? "VERIFIED"
                  : "REJECTED"
                : event.verificationStatus,
              invoice: event.invoice,
              documentId: event.documentId,
              size: event.size,
              signedBy: event.signedBy,
              verificationReason: checks.get(event.id)?.reason,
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

  async listExceptionQueue(actor: Actor, query: ExceptionListQuery) {
    const [contracts, milestones, events] = await Promise.all([
      this.repository.list(CONTRACTS) as Promise<ContractRecord[]>,
      this.repository.list(MILESTONES) as Promise<MilestoneRecord[]>,
      this.repository.list(EVENTS) as Promise<StoredEvent[]>,
    ]);
    const visibleContracts = new Map(
      contracts
        .filter((contract) => canSee(contract, actor))
        .map((contract) => [contract.id, contract]),
    );
    const visibleMilestones = new Map(
      milestones
        .filter(({ contractId }) => visibleContracts.has(contractId))
        .map((milestone) => [milestone.id, milestone]),
    );
    const eventsByMilestone = new Map<string, StoredEvent[]>();
    for (const event of events) {
      if (
        visibleMilestones.get(event.milestoneId)?.contractId !==
        event.contractId
      )
        continue;
      const group = eventsByMilestone.get(event.milestoneId);
      if (group) group.push(event);
      else eventsByMilestone.set(event.milestoneId, [event]);
    }
    const rows: ExceptionQueueRow[] = [];
    for (const milestone of visibleMilestones.values()) {
      const contract = visibleContracts.get(milestone.contractId)!;
      initializeImportedConditions(milestone, contract.snapshot);
      const row = exceptionQueueRow(
        actor,
        milestone,
        contract,
        eventsByMilestone.get(milestone.id) ?? [],
      );
      if (row) rows.push(row);
    }
    return runList(
      rows,
      {
        page: query.page,
        limit: query.limit ?? 20,
        search: query.search,
        filters: query.state ? { state: [query.state] } : undefined,
      },
      exceptionList,
    );
  }

  async listExceptions(actor: Actor, id: string) {
    const { milestone, contract } = await this.executions.readMilestone(
      actor,
      id,
    );
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    return exceptionWorkspace(actor, milestone, contract, events);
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
    const [receipt] = await this.recordMany(actor, id, [apply]);
    return receipt;
  }

  private async recordMany(
    actor: Actor,
    id: string,
    actions: ApplyAction[],
    validate?: (milestone: MilestoneRecord, contract: ContractRecord) => void,
  ) {
    const now = new Date().toISOString();
    const metadata = { version: 1, createdAt: now, updatedAt: now };
    const records = await this.repository.transact(
      [CONTRACTS, MILESTONES, EVENTS, OUTBOX, ACCEPTANCE_REQUESTS],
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
        if (contract.lifecycle !== "ACTIVE")
          throw new ConflictException("CONTRACT_CLOSED");
        initializeImportedConditions(milestone, contract.snapshot);
        if (isMilestoneLocked(milestone, contract)) {
          throw new ConflictException("MILESTONE_LOCKED");
        }
        validate?.(milestone, contract);
        const events = tables[EVENTS] as StoredEvent[];
        return actions.map((apply) => {
          const eventId = randomUUID();
          const action = apply(milestone, contract, events, eventId);
          if (
            action.kind === "EVIDENCE" &&
            action.documentId &&
            actor.organizationId === contract.buyerId
          ) {
            const request = openAcceptance(
              tables[ACCEPTANCE_REQUESTS] as AcceptanceRequest[],
              id,
            );
            if (request?.eventTypes.includes(action.eventType)) {
              action.effectiveAt = request.requestedAt;
              action.acceptanceRequestId = request.id;
              action.acceptanceFiledBy = actor.displayName;
            }
          }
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
            action.kind !== "EXCEPTION_DECIDED" &&
            action.kind !== "APPROVAL_INFO_REQUESTED"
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
          if (action.kind === "EVIDENCE" && action.documentId)
            enqueue(
              tables,
              newEvent({
                source: "execution",
                type: "verification.requested",
                subject: { resource: EVENTS, id: eventId },
                actor,
                data: {
                  evidenceId: eventId,
                  documentId: action.documentId,
                  kind: "DOCUMENT",
                },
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
                    action.kind === "DISPUTE_OPENED"
                      ? eventId
                      : action.disputeId,
                  recipientIds: [
                    ...new Set(contract.members.map(({ userId }) => userId)),
                  ],
                },
              }),
            );
          }
          return {
            id:
              action.kind === "EXCEPTION_DECIDED"
                ? action.exceptionId
                : eventId,
            recordId: eventId,
            milestoneId: id,
            status:
              action.kind === "EXCEPTION_DECIDED"
                ? action.approved
                  ? "APPROVED"
                  : "REJECTED"
                : milestone.status,
          };
        });
      },
      (results) =>
        results.map(({ recordId }) => ({
          ...metadata,
          id: randomUUID(),
          organizationId: actor.organizationId,
          actorId: actor.id,
          actorRole: actor.role,
          action: "RECORD_MILESTONE_EVENT",
          resource: EVENTS,
          recordId,
        })),
    );
    return records.map(({ recordId: _, ...receipt }) => receipt);
  }
}
