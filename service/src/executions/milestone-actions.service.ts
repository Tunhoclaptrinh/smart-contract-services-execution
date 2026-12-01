import {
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
import { canSee } from "./executions.service";
import type {
  ApprovalInput,
  EvidenceInput,
  Invoice,
} from "./milestone-action.dto";
import { MILESTONES, type MilestoneRecord } from "./milestones";

const EVENTS = "events";

type Action =
  | (Omit<EvidenceInput, "invoice"> & {
      kind: "EVIDENCE";
      verificationStatus: "UNVERIFIED";
      invoice?: Invoice;
    })
  | { kind: "APPROVAL"; note?: string };

type MilestoneEvent = RecordEntity &
  Action & {
    contractId: string;
    milestoneId: string;
    actorId: string;
    actorRole: Actor["role"];
    organizationId: string;
  };

type ApplyAction = (
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: MilestoneEvent[],
) => Action;

function checkedInvoice(
  invoice: Invoice | undefined,
  milestone: MilestoneRecord,
  contract: ContractRecord,
  events: MilestoneEvent[],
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
  if (milestone.status === "ON_HOLD") return;
  const remaining = milestone.pending.filter(({ state }) => state !== "DONE");
  const needsEvidence = remaining.some(
    ({ kind }) => kind === "EVIDENCE" || kind === "UNAUTHORIZED",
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

@Injectable()
export class MilestoneActionsService {
  constructor(@Inject(Repository) private readonly repository: Repository) {}

  submitEvidence(actor: Actor, id: string, input: EvidenceInput) {
    return this.record(actor, id, (milestone, contract, events) => {
      const { invoice, ...evidence } = input;
      const condition = milestone.pending.find(
        ({ kind, subject }) =>
          kind === "EVIDENCE" && subject === input.eventType,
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

  private record(actor: Actor, id: string, apply: ApplyAction) {
    const now = new Date().toISOString();
    const metadata = { version: 1, createdAt: now, updatedAt: now };
    return this.repository.transact(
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
        if (
          contract.lifecycle !== "ACTIVE" ||
          ["COMPLETED", "REJECTED", "PAYMENT_REQUESTED"].includes(
            milestone.status,
          )
        ) {
          throw new ConflictException("MILESTONE_LOCKED");
        }
        const events = tables[EVENTS] as MilestoneEvent[];
        const action = apply(milestone, contract, events);
        const eventId = randomUUID();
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
        updateMilestoneStatus(milestone);
        milestone.updatedAt = now;
        milestone.version++;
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
        return { id: eventId, milestoneId: id, status: milestone.status };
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
          recordId: result.id,
        },
      ],
    );
  }
}
