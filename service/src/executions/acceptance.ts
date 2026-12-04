import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Repository, type Actor, type RecordEntity } from "@sc/nest-common";
import { businessDate } from "./business-date";
import {
  ACCEPTANCE_REQUESTS,
  CONTRACTS,
  type ContractRecord,
} from "./contracts";
import { canSee, ExecutionsService } from "./executions.service";
import { MILESTONES, type MilestoneRecord } from "./milestones";

type Person = { id: string; name: string };

export interface AcceptanceRequest extends RecordEntity {
  contractId: string;
  milestoneId: string;
  sequence: number;
  state: "OPEN" | "CONFIRMED" | "DECLINED";
  eventTypes: string[];
  requestedBy: Person;
  requestedAt: string;
  respondBy: string;
  note: string | null;
  decidedBy: Person | null;
  decidedAt: string | null;
  decisionNote: string | null;
  eventIds: string[];
}

export const openAcceptance = (requests: AcceptanceRequest[], id: string) =>
  requests.find(
    (request) => request.milestoneId === id && request.state === "OPEN",
  );

const buyerDocuments = (milestone: MilestoneRecord) =>
  milestone.pending
    .filter(
      ({ side, kind, state, subject }) =>
        side === "BUYER" &&
        (kind === "EVIDENCE" || kind === "UNAUTHORIZED") &&
        state !== "DONE" &&
        subject !== "CONTRACT_SIGNED",
    )
    .flatMap(({ subject }) => (subject ? [subject] : []));

const supplierDone = (milestone: MilestoneRecord) =>
  !milestone.pending.some(
    ({ side, kind, state }) =>
      side === "SUPPLIER" &&
      (kind === "EVIDENCE" || kind === "UNAUTHORIZED") &&
      state !== "DONE",
  );

const eligible = (contract: ContractRecord, milestone: MilestoneRecord) =>
  contract.lifecycle === "ACTIVE" &&
  contract.origin !== "DATA_PACK" &&
  ![
    "COMPLETED",
    "REJECTED",
    "PAYMENT_REQUESTED",
    "PAID_WITH_PENALTY",
    "ELIGIBLE_FOR_PAYMENT",
  ].includes(milestone.status);

export function finishAcceptance(
  request: AcceptanceRequest,
  state: "CONFIRMED" | "DECLINED",
  person: Person,
  now: string,
  note: string | null,
) {
  request.state = state;
  request.decidedBy = person;
  request.decidedAt = now;
  request.decisionNote = note;
  request.updatedAt = now;
  request.version++;
}

@Injectable()
export class AcceptanceService {
  constructor(
    @Inject(Repository) private readonly repo: Repository,
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
  ) {}

  async list(actor: Actor, id: string) {
    const { contract, milestone } = await this.executions.readMilestone(
      actor,
      id,
    );
    const all = (await this.repo.list(
      ACCEPTANCE_REQUESTS,
    )) as AcceptanceRequest[];
    const open = openAcceptance(all, id);
    const permitted = eligible(contract, milestone);
    return {
      requests: all
        .filter((row) => row.milestoneId === id)
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)),
      canRequest:
        permitted &&
        actor.role === "SUPPLIER" &&
        actor.organizationId === contract.supplierId &&
        !open &&
        !!buyerDocuments(milestone).length &&
        supplierDone(milestone),
      canDecline:
        permitted &&
        actor.role === "LEGAL_REVIEWER" &&
        actor.organizationId === contract.buyerId &&
        !!open &&
        !milestone.pending.some(
          ({ side, state, subject }) =>
            side === "BUYER" &&
            state === "WAITING" &&
            !!subject &&
            open.eventTypes.includes(subject),
        ),
    };
  }

  async change(
    actor: Actor,
    id: string,
    action: "request" | "decline",
    note?: string,
  ) {
    const now = new Date();
    const at = now.toISOString();
    const person = { id: actor.id, name: actor.displayName };
    return this.repo.transact(
      [CONTRACTS, MILESTONES, ACCEPTANCE_REQUESTS],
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
        if (contract.origin === "DATA_PACK")
          throw new ForbiddenException("DATA_PACK_LOCKED");
        if (contract.lifecycle !== "ACTIVE")
          throw new ConflictException("CONTRACT_CLOSED");
        if (!eligible(contract, milestone))
          throw new ConflictException("MILESTONE_LOCKED");
        const requests = tables[ACCEPTANCE_REQUESTS] as AcceptanceRequest[];
        const open = openAcceptance(requests, id);
        if (action === "decline") {
          if (
            actor.role !== "LEGAL_REVIEWER" ||
            actor.organizationId !== contract.buyerId
          )
            throw new ForbiddenException("CANNOT_DECLINE_ACCEPTANCE");
          if (!open)
            throw new NotFoundException("ACCEPTANCE_REQUEST_NOT_FOUND");
          if (!note?.trim()) throw new BadRequestException("NOTE_REQUIRED");
          if (
            milestone.pending.some(
              ({ side, state, subject }) =>
                side === "BUYER" &&
                state === "WAITING" &&
                !!subject &&
                open.eventTypes.includes(subject),
            )
          )
            throw new ConflictException("EVIDENCE_VERIFYING");
          finishAcceptance(open, "DECLINED", person, at, note.trim());
          return open;
        }
        if (
          actor.role !== "SUPPLIER" ||
          actor.organizationId !== contract.supplierId
        )
          throw new ForbiddenException("CANNOT_REQUEST_ACCEPTANCE");
        if (open) throw new ConflictException("ACCEPTANCE_REQUEST_PENDING");
        const eventTypes = buyerDocuments(milestone);
        if (!eventTypes.length)
          throw new BadRequestException("NOTHING_TO_ACCEPT");
        if (!supplierDone(milestone))
          throw new BadRequestException("EVIDENCE_INCOMPLETE");
        const request: AcceptanceRequest = {
          id: randomUUID(),
          version: 1,
          createdAt: at,
          updatedAt: at,
          organizationId: contract.buyerId,
          contractId: contract.id,
          milestoneId: id,
          sequence: milestone.sequence,
          state: "OPEN",
          eventTypes,
          requestedBy: person,
          requestedAt: at,
          respondBy: businessDate(new Date(now.getTime() + 5 * 86_400_000)),
          note: note?.trim() || null,
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          eventIds: [],
        };
        requests.push(request);
        return request;
      },
      (request) => [
        {
          id: randomUUID(),
          version: 1,
          createdAt: at,
          updatedAt: at,
          organizationId: actor.organizationId,
          actorId: actor.id,
          actorRole: actor.role,
          action:
            action === "request" ? "REQUEST_ACCEPTANCE" : "DECLINE_ACCEPTANCE",
          resource: ACCEPTANCE_REQUESTS,
          recordId: request.id,
        },
      ],
    );
  }
}
