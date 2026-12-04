import { randomUUID } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  Repository,
  consume,
  type Actor,
  type EventBus,
  type EventEnvelope,
  type RecordEntity,
} from "@sc/nest-common";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { canSee } from "./executions.service";
import { MILESTONES, type MilestoneRecord } from "./milestones";
import { signedEvaluationPolicy } from "./signed-evaluation-policy";

export const PAYMENT_RESERVATIONS = "payment-reservations";
export interface DecisionReference {
  evaluationId: string;
  decisionSha256: string;
  payableVnd: string;
}
interface Reservation extends RecordEntity, DecisionReference {
  milestoneId: string;
  contractId: string;
  organizationId: string;
  state: "RESERVED" | "CONFIRMED" | "CANCELLED";
  priorStatus: MilestoneRecord["status"];
  penaltyVnd: string;
  orderId?: string;
}
type Tables = Record<string, RecordEntity[]>;

function readMilestone(tables: Tables, id: string) {
  const milestone = (tables[MILESTONES] as MilestoneRecord[]).find(
    (row) => row.id === id,
  );
  if (!milestone) throw new NotFoundException("MILESTONE_NOT_FOUND");
  return milestone;
}

function readReservation(tables: Tables, milestoneId: string, id: string) {
  const row = (tables[PAYMENT_RESERVATIONS] as Reservation[]).find(
    (item) => item.id === id && item.milestoneId === milestoneId,
  );
  if (!row) throw new NotFoundException("PAYMENT_RESERVATION_NOT_FOUND");
  return row;
}

function row(record: Reservation, milestone: MilestoneRecord) {
  return {
    reservationId: record.id,
    milestoneId: record.milestoneId,
    contractId: record.contractId,
    state: record.state,
    milestoneStatus: milestone.status,
    evaluationId: record.evaluationId,
    decisionSha256: record.decisionSha256,
    payableVnd: record.payableVnd,
    orderId: record.orderId,
  };
}

function touchMilestone(milestone: MilestoneRecord, now: string) {
  if (milestone.decisionVersion === milestone.version)
    milestone.decisionVersion++;
  milestone.version++;
  milestone.updatedAt = now;
}

function audit(
  action: string,
  reservation: Reservation,
  now: string,
  actorId = "payment",
) {
  return {
    id: randomUUID(),
    version: 1,
    createdAt: now,
    updatedAt: now,
    action,
    actorId,
    resource: PAYMENT_RESERVATIONS,
    recordId: reservation.id,
    organizationId: reservation.organizationId,
  };
}

@Injectable()
export class PaymentReservationsService {
  constructor(@Inject(Repository) private readonly repo: Repository) {}

  async reserve(
    actor: Actor,
    milestoneId: string,
    id: string,
    decision: DecisionReference,
  ) {
    const now = new Date().toISOString();
    const result = await this.repo.transact(
      [CONTRACTS, MILESTONES, PAYMENT_RESERVATIONS],
      (tables) => {
        const milestone = readMilestone(tables, milestoneId);
        const contract = (tables[CONTRACTS] as ContractRecord[]).find(
          ({ id }) => id === milestone.contractId,
        );
        if (!contract || !canSee(contract, actor))
          throw new ForbiddenException("CONTRACT_ACCESS_DENIED");
        if (actor.organizationId !== contract.buyerId)
          throw new ForbiddenException("BUYER_ONLY");
        const records = tables[PAYMENT_RESERVATIONS] as Reservation[];
        const existing = records.find((item) => item.id === id);
        if (existing) {
          if (
            existing.milestoneId !== milestoneId ||
            existing.organizationId !== actor.organizationId ||
            existing.evaluationId !== decision.evaluationId ||
            existing.decisionSha256 !== decision.decisionSha256 ||
            existing.payableVnd !== decision.payableVnd
          )
            throw new UnprocessableEntityException("IDEMPOTENCY_KEY_REUSED");
          return { reservation: existing, milestone, created: false };
        }
        if (
          milestone.paymentReservationId ||
          milestone.status === "PAYMENT_REQUESTED"
        )
          throw new ConflictException("MILESTONE_LOCKED");
        if (
          contract.lifecycle !== "ACTIVE" ||
          !["ELIGIBLE_FOR_PAYMENT", "PAID_WITH_PENALTY"].includes(
            milestone.status,
          ) ||
          milestone.pending.some(
            ({ kind, state }) => kind !== "PAYMENT" && state !== "DONE",
          )
        )
          throw new ConflictException("MILESTONE_NOT_ELIGIBLE");
        const result = milestone.decision;
        if (
          (contract.origin === "APP" &&
            !signedEvaluationPolicy(contract.snapshot, milestone.sequence)) ||
          !result?.persisted ||
          milestone.decisionVersion !== milestone.version ||
          !["RELEASE", "PENALTY"].includes(result.decision) ||
          result.evaluationId !== decision.evaluationId ||
          result.decisionSha256 !== decision.decisionSha256 ||
          result.amounts.payableVnd !== decision.payableVnd ||
          BigInt(decision.payableVnd) <= 0n
        )
          throw new ConflictException("DECISION_CHANGED");
        const reservation: Reservation = {
          id,
          version: 1,
          createdAt: now,
          updatedAt: now,
          milestoneId,
          contractId: contract.id,
          organizationId: contract.buyerId,
          ...decision,
          state: "RESERVED",
          priorStatus: milestone.status,
          penaltyVnd: result.amounts.penaltyVnd,
        };
        records.push(reservation);
        milestone.paymentReservationId = id;
        milestone.status = "PAYMENT_REQUESTED";
        for (const condition of milestone.pending)
          if (condition.kind === "PAYMENT") condition.state = "WAITING";
        touchMilestone(milestone, now);
        return { reservation, milestone, created: true };
      },
      ({ reservation, created }) =>
        created ? [audit("RESERVE_MILESTONE", reservation, now, actor.id)] : [],
    );
    return {
      data: row(result.reservation, result.milestone),
      created: result.created,
    };
  }

  async get(milestoneId: string, id: string) {
    return this.repo.transact([MILESTONES, PAYMENT_RESERVATIONS], (tables) =>
      row(
        readReservation(tables, milestoneId, id),
        readMilestone(tables, milestoneId),
      ),
    );
  }

  async update(milestoneId: string, id: string, orderId?: string) {
    const now = new Date().toISOString();
    return this.repo
      .transact(
        [MILESTONES, PAYMENT_RESERVATIONS],
        (tables) => {
          const milestone = readMilestone(tables, milestoneId);
          const reservation = readReservation(tables, milestoneId, id);
          const next = orderId ? "CONFIRMED" : "CANCELLED";
          if (reservation.state === next && reservation.orderId === orderId)
            return { data: row(reservation, milestone), changed: null };
          if (
            reservation.state !== "RESERVED" ||
            milestone.status !== "PAYMENT_REQUESTED" ||
            milestone.paymentReservationId !== id
          )
            throw new ConflictException("RESERVATION_STATE_CONFLICT");
          if (orderId) {
            if (
              (tables[PAYMENT_RESERVATIONS] as Reservation[]).some(
                (item) => item.orderId === orderId,
              )
            )
              throw new ConflictException("RESERVATION_STATE_CONFLICT");
            reservation.orderId = orderId;
          } else {
            milestone.status = reservation.priorStatus;
            for (const condition of milestone.pending)
              if (condition.kind === "PAYMENT") condition.state = "BLOCKING";
            delete milestone.paymentReservationId;
            touchMilestone(milestone, now);
          }
          reservation.state = next;
          reservation.updatedAt = now;
          reservation.version++;
          return { data: row(reservation, milestone), changed: reservation };
        },
        ({ changed }) =>
          changed
            ? [
                audit(
                  orderId
                    ? "CONFIRM_PAYMENT_RESERVATION"
                    : "CANCEL_PAYMENT_RESERVATION",
                  changed,
                  now,
                ),
              ]
            : [],
      )
      .then(({ data }) => data);
  }

  subscribe(bus: EventBus) {
    return consume(bus, this.repo, {
      queue: "execution.payments",
      types: ["payment.settled"],
      handle: (event) => this.settle(event),
    });
  }

  async settle(event: EventEnvelope) {
    const { milestoneId, orderId, amountVnd } = event.data;
    if (event.source !== "payment" || event.type !== "payment.settled") return;
    if (
      typeof milestoneId !== "string" ||
      typeof orderId !== "string" ||
      typeof amountVnd !== "string"
    )
      throw new Error("INVALID_PAYMENT_SETTLEMENT");
    const now = new Date().toISOString();
    await this.repo.transact(
      [MILESTONES, PAYMENT_RESERVATIONS],
      (tables) => {
        const milestone = readMilestone(tables, milestoneId);
        const reservation = (
          tables[PAYMENT_RESERVATIONS] as Reservation[]
        ).find(
          (record) =>
            record.id === milestone.paymentReservationId &&
            record.state === "CONFIRMED" &&
            record.orderId === orderId,
        );
        if (
          !reservation ||
          reservation.organizationId !== event.organizationId ||
          reservation.payableVnd !== amountVnd
        )
          throw new Error("PAYMENT_SETTLEMENT_MISMATCH");
        if (
          milestone.status === "COMPLETED" &&
          milestone.payment?.orderId === orderId
        )
          return null;
        if (milestone.status !== "PAYMENT_REQUESTED")
          throw new Error("PAYMENT_SETTLEMENT_MISMATCH");
        milestone.payment = {
          orderId,
          amountVnd,
          payableVnd: reservation.payableVnd,
          penaltyVnd: reservation.penaltyVnd,
          settledAt: event.occurredAt,
        };
        milestone.status = "COMPLETED";
        milestone.pending = milestone.pending.filter(
          ({ kind }) => kind !== "PAYMENT",
        );
        touchMilestone(milestone, now);
        return reservation;
      },
      (reservation) =>
        reservation
          ? [audit("SETTLE_MILESTONE_PAYMENT", reservation, now)]
          : [],
    );
  }
}
