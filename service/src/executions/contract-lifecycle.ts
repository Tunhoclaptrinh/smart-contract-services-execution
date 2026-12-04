import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Repository, canonical, sha256, type Actor } from "@sc/nest-common";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { canSee, ExecutionsService } from "./executions.service";
import type { AmendmentInput, LifecycleVote } from "./lifecycle.dto";
import { MILESTONES, type MilestoneRecord } from "./milestones";

type Person = { id: string; name: string };
type AgreementState = "PROPOSED" | "ACCEPTED" | "REJECTED" | "WITHDRAWN";
interface Agreement {
  id: string;
  state: AgreementState;
  proposedBy: Person;
  proposedAt: string;
  decidedBy: Person | null;
  decidedAt: string | null;
  decisionNote: string | null;
  digest: string;
}

export interface Amendment extends Agreement {
  contractCode: string;
  number: number;
  reason: string;
  endDate: { from: string; to: string } | null;
  dueDates: Array<{
    sequence: number;
    milestoneId: string;
    from: string | null;
    to: string;
  }>;
}

export interface Liquidation extends Agreement {
  note: string;
  totals: {
    valueVnd: string;
    paidVnd: string;
    penaltyVnd: string;
    rejectedVnd: string;
  };
}

const isEditor = (actor: Actor, contract: ContractRecord) =>
  actor.organizationId === contract.buyerId &&
  ["CONTRACT_OWNER", "LEGAL_REVIEWER"].includes(actor.role);
const isSupplier = (actor: Actor, contract: ContractRecord) =>
  actor.organizationId === contract.supplierId && actor.role === "SUPPLIER";
const active = (contract: ContractRecord) =>
  contract.lifecycle === "ACTIVE" && contract.origin !== "DATA_PACK";
const decided = (milestone: MilestoneRecord) =>
  [
    "COMPLETED",
    "REJECTED",
    "ELIGIBLE_FOR_PAYMENT",
    "PAID_WITH_PENALTY",
    "PAYMENT_REQUESTED",
  ].includes(milestone.status);
const pendingAmendment = (contract: ContractRecord) =>
  contract.amendments?.find(({ state }) => state === "PROPOSED");
const latestLiquidation = (contract: ContractRecord) =>
  contract.liquidations?.at(-1);
const settled = (milestones: MilestoneRecord[]) =>
  milestones.length > 0 &&
  milestones.every(
    ({ status, payment }) =>
      status === "REJECTED" || (status === "COMPLETED" && !!payment),
  );

export function contractLifecycleView(
  actor: Actor,
  contract: ContractRecord,
  milestones: MilestoneRecord[],
) {
  const writable = active(contract);
  const editor = isEditor(actor, contract);
  const supplier = isSupplier(actor, contract);
  const amendment = pendingAmendment(contract);
  const liquidation = latestLiquidation(contract);
  const pending = liquidation?.state === "PROPOSED";
  return {
    amendments: contract.amendments ?? [],
    liquidation: liquidation ?? null,
    effectiveEndDate: contract.amendedEndDate ?? contract.endDate,
    liquidatedAt: contract.liquidatedAt ?? null,
    canProposeAmendment:
      writable && editor && !amendment && !pending && !settled(milestones),
    canDecideAmendment: writable && supplier && !!amendment,
    canWithdrawAmendment: writable && editor && !!amendment,
    canProposeLiquidation:
      writable && editor && !amendment && !pending && settled(milestones),
    canDecideLiquidation: writable && supplier && pending === true,
    canWithdrawLiquidation: writable && editor && pending === true,
  };
}

function checkSchedule(
  contract: ContractRecord,
  milestones: MilestoneRecord[],
  endDate: string,
  dueDates: Map<number, string>,
) {
  for (const sequence of dueDates.keys()) {
    if (!milestones.some((item) => item.sequence === sequence))
      throw new NotFoundException("MILESTONE_NOT_FOUND");
  }
  let lastDate = contract.startDate;
  for (const milestone of [...milestones].sort(
    (a, b) => a.sequence - b.sequence,
  )) {
    const proposed = dueDates.get(milestone.sequence);
    if (proposed && decided(milestone))
      throw new BadRequestException("MILESTONE_CLOSED");
    const date = proposed ?? milestone.dueDate;
    if (!date) continue;
    if (date < lastDate || date > endDate)
      throw new BadRequestException("DUE_DATE_OUT_OF_RANGE");
    lastDate = date;
  }
}

function settledTotals(
  contract: ContractRecord,
  milestones: MilestoneRecord[],
): Liquidation["totals"] {
  let paid = 0n,
    penalty = 0n,
    rejected = 0n;
  for (const milestone of milestones) {
    if (milestone.status === "REJECTED")
      rejected += BigInt(milestone.plannedVnd);
    if (milestone.status === "COMPLETED" && milestone.payment) {
      paid += BigInt(milestone.payment.payableVnd);
      penalty += BigInt(milestone.payment.penaltyVnd);
    }
  }
  return {
    valueVnd: contract.valueVnd,
    paidVnd: String(paid),
    penaltyVnd: String(penalty),
    rejectedVnd: String(rejected),
  };
}

function proposal(
  id: string,
  actor: Actor,
  now: string,
  payload: object,
): Agreement {
  return {
    id,
    state: "PROPOSED",
    proposedAt: now,
    proposedBy: { id: actor.id, name: actor.displayName },
    decidedAt: null,
    decidedBy: null,
    decisionNote: null,
    digest: sha256(canonical(payload)),
  };
}

function decide(
  record: Agreement,
  actor: Actor,
  now: string,
  input?: LifecycleVote,
) {
  const note = input?.note?.trim() || null;
  if (input?.choice === "REJECT" && !note)
    throw new BadRequestException("NOTE_REQUIRED");
  record.state = input
    ? input.choice === "ACCEPT"
      ? "ACCEPTED"
      : "REJECTED"
    : "WITHDRAWN";
  record.decidedAt = now;
  record.decidedBy = { id: actor.id, name: actor.displayName };
  record.decisionNote = note;
}

@Injectable()
export class ContractLifecycleService {
  constructor(
    @Inject(Repository) private readonly repo: Repository,
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
  ) {}

  async get(actor: Actor, id: string) {
    const contract = await this.executions.readContract(actor, id);
    const milestones = (
      (await this.repo.list(MILESTONES)) as MilestoneRecord[]
    ).filter(({ contractId }) => contractId === id);
    return contractLifecycleView(actor, contract, milestones);
  }

  proposeAmendment(actor: Actor, id: string, input: AmendmentInput) {
    return this.change(
      actor,
      id,
      "PROPOSE_AMENDMENT",
      (contract, milestones, now) => {
        if (!isEditor(actor, contract))
          throw new ForbiddenException("CANNOT_AMEND");
        if (pendingAmendment(contract))
          throw new ConflictException("AMENDMENT_PENDING");
        if (latestLiquidation(contract)?.state === "PROPOSED")
          throw new ConflictException("LIQUIDATION_PENDING");
        const oldEnd = contract.amendedEndDate ?? contract.endDate;
        if (input.endDate && input.endDate <= contract.startDate)
          throw new BadRequestException("INVALID_DATES");
        const endDate =
          input.endDate && input.endDate !== oldEnd
            ? { from: oldEnd, to: input.endDate }
            : null;
        const dueDates = new Map(
          (input.dueDates ?? []).map(({ sequence, dueDate }) => [
            sequence,
            dueDate,
          ]),
        );
        if (dueDates.size !== (input.dueDates?.length ?? 0))
          throw new BadRequestException("INVALID_DATES");
        for (const milestone of milestones) {
          if (dueDates.get(milestone.sequence) === milestone.dueDate)
            dueDates.delete(milestone.sequence);
        }
        if (!endDate && !dueDates.size)
          throw new BadRequestException("AMENDMENT_EMPTY");
        checkSchedule(contract, milestones, endDate?.to ?? oldEnd, dueDates);
        const number = (contract.amendments?.length ?? 0) + 1;
        const details = {
          contractCode: id,
          number,
          reason: input.reason.trim(),
          endDate,
          dueDates: [...dueDates]
            .sort(([a], [b]) => a - b)
            .map(([sequence, to]) => {
              const row = milestones.find((m) => m.sequence === sequence)!;
              return { sequence, milestoneId: row.id, from: row.dueDate, to };
            }),
        };
        const record: Amendment = {
          ...proposal(
            `${id}-PL${String(number).padStart(2, "0")}`,
            actor,
            now,
            details,
          ),
          ...details,
        };
        (contract.amendments ??= []).push(record);
        return record;
      },
    );
  }

  decideAmendment(
    actor: Actor,
    id: string,
    amendmentId: string,
    input?: LifecycleVote,
  ) {
    return this.change(
      actor,
      id,
      input ? "DECIDE_AMENDMENT" : "WITHDRAW_AMENDMENT",
      (contract, milestones, now) => {
        if (input ? !isSupplier(actor, contract) : !isEditor(actor, contract))
          throw new ForbiddenException(
            input ? "CANNOT_DECIDE_AMENDMENT" : "CANNOT_AMEND",
          );
        const record = contract.amendments?.find(
          (row) => row.id === amendmentId,
        );
        if (!record) throw new NotFoundException("AMENDMENT_NOT_FOUND");
        if (record.state !== "PROPOSED")
          throw new ConflictException("AMENDMENT_CLOSED");
        if (input?.choice === "ACCEPT") {
          checkSchedule(
            contract,
            milestones,
            record.endDate?.to ?? contract.amendedEndDate ?? contract.endDate,
            new Map(record.dueDates.map(({ sequence, to }) => [sequence, to])),
          );
          for (const change of record.dueDates) {
            const row = milestones.find(({ id }) => id === change.milestoneId)!;
            row.dueDate = change.to;
            row.version++;
            row.updatedAt = now;
          }
          if (record.endDate) contract.amendedEndDate = record.endDate.to;
        }
        decide(record, actor, now, input);
        return record;
      },
    );
  }

  proposeLiquidation(actor: Actor, id: string, note?: string) {
    return this.change(
      actor,
      id,
      "PROPOSE_LIQUIDATION",
      (contract, milestones, now) => {
        if (!isEditor(actor, contract))
          throw new ForbiddenException("CANNOT_LIQUIDATE");
        if (!settled(milestones))
          throw new BadRequestException("MILESTONES_OPEN");
        if (pendingAmendment(contract))
          throw new ConflictException("AMENDMENT_PENDING");
        if (latestLiquidation(contract)?.state === "PROPOSED")
          throw new ConflictException("LIQUIDATION_PENDING");
        const totals = settledTotals(contract, milestones);
        const text = note?.trim() ?? "";
        const record: Liquidation = {
          ...proposal(randomUUID(), actor, now, {
            contractCode: id,
            note: text,
            totals,
          }),
          note: text,
          totals,
        };
        (contract.liquidations ??= []).push(record);
        return record;
      },
    );
  }

  decideLiquidation(
    actor: Actor,
    id: string,
    liquidationId: string,
    input?: LifecycleVote,
  ) {
    return this.change(
      actor,
      id,
      input ? "DECIDE_LIQUIDATION" : "WITHDRAW_LIQUIDATION",
      (contract, milestones, now) => {
        if (input ? !isSupplier(actor, contract) : !isEditor(actor, contract))
          throw new ForbiddenException(
            input ? "CANNOT_DECIDE_LIQUIDATION" : "CANNOT_LIQUIDATE",
          );
        const record = latestLiquidation(contract);
        if (!record || record.id !== liquidationId)
          throw new NotFoundException("LIQUIDATION_NOT_FOUND");
        if (record.state !== "PROPOSED")
          throw new ConflictException("LIQUIDATION_CLOSED");
        if (input?.choice === "ACCEPT") {
          if (
            !settled(milestones) ||
            canonical(settledTotals(contract, milestones)) !==
              canonical(record.totals)
          )
            throw new ConflictException("LIQUIDATION_STALE");
          contract.lifecycle = "CLOSED";
          contract.liquidatedAt = now;
        }
        decide(record, actor, now, input);
        return record;
      },
    );
  }

  private change<T extends Agreement>(
    actor: Actor,
    id: string,
    action: string,
    apply: (
      contract: ContractRecord,
      milestones: MilestoneRecord[],
      now: string,
    ) => T,
  ) {
    const now = new Date().toISOString();
    return this.repo.transact(
      [CONTRACTS, MILESTONES],
      (tables) => {
        const contract = (tables[CONTRACTS] as ContractRecord[]).find(
          (row) => row.id === id,
        );
        if (!contract) throw new NotFoundException("CONTRACT_NOT_FOUND");
        if (!canSee(contract, actor))
          throw new ForbiddenException("CONTRACT_ACCESS_DENIED");
        if (contract.origin === "DATA_PACK")
          throw new ForbiddenException("DATA_PACK_LOCKED");
        if (contract.lifecycle !== "ACTIVE")
          throw new ConflictException("CONTRACT_CLOSED");
        const milestones = (tables[MILESTONES] as MilestoneRecord[]).filter(
          ({ contractId }) => contractId === id,
        );
        const record = apply(contract, milestones, now);
        contract.version++;
        contract.updatedAt = now;
        return record;
      },
      (record) => [
        {
          id: randomUUID(),
          version: 1,
          createdAt: now,
          updatedAt: now,
          organizationId: actor.organizationId,
          actorId: actor.id,
          actorRole: actor.role,
          action,
          resource: CONTRACTS,
          recordId: id,
          referenceId: record.id,
        },
      ],
    );
  }
}
