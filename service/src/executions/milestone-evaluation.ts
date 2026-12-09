import {
  BadGatewayException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from "@nestjs/common";
import { Repository, ServiceClient, type Actor } from "@sc/nest-common";
import { randomUUID } from "node:crypto";
import { businessDate } from "./business-date";
import { openAcceptance, type AcceptanceRequest } from "./acceptance";
import {
  ACCEPTANCE_REQUESTS,
  CONTRACTS,
  type ContractRecord,
} from "./contracts";
import { EVENTS } from "./datapack-event";
import { ExecutionsService } from "./executions.service";
import {
  evidenceChecks,
  updateMilestoneStatus,
  type StoredEvent,
} from "./milestone-actions.service";
import {
  MILESTONES,
  type MilestoneDecision,
  type MilestoneRecord,
} from "./milestones";
import { signedEvaluationPolicy } from "./signed-evaluation-policy";

interface FactEvent {
  id: string;
  contractId: string;
  milestoneId: string;
  occurredAt: string;
  type: string;
  status: string;
  actorPartyId: string;
  documentId?: string;
  referenceEventId?: string;
}

type Simulation = {
  actor: Actor;
  evidenceTypes?: string[];
  acceptance?: AcceptanceRequest;
};

const buyerEvents = [
  "CONTRACT_SIGNED",
  "KICKOFF_CONFIRMED",
  "REQUIREMENTS_APPROVED",
  "UAT_PASSED",
  "ACCEPTANCE",
  "DISPUTE",
];
const supplierEvents = [
  "DELIVERY",
  "INVOICE",
  "GO_LIVE",
  "SERVICE_ACTIVATED",
  "SERVICE_COMPLETED",
  "WARRANTY_COMPLETED",
  "DISPUTE",
];
const locked = new Set([
  "PAYMENT_REQUESTED",
  "COMPLETED",
  "PAID_WITH_PENALTY",
  "REJECTED",
]);

export function evaluationFacts(
  contract: ContractRecord,
  milestone: MilestoneRecord,
  records: StoredEvent[],
  simulation?: Simulation,
) {
  const snapshot = contract.snapshot;
  const terms = snapshot?.milestones.find(
    ({ sequence }) => sequence === milestone.sequence,
  );
  const policy = signedEvaluationPolicy(snapshot, milestone.sequence);
  if (!snapshot || !terms || !policy)
    throw new ConflictException("SIGNED_FACTS_UNAVAILABLE");
  const { autoReleaseAllowed, ...milestonePolicy } = policy;
  const sealedAt = new Date(snapshot.document.sealedAt);
  if (Number.isNaN(sealedAt.getTime()))
    throw new ConflictException("SIGNED_FACTS_UNAVAILABLE");
  const events: FactEvent[] = [];
  const context = { contractId: contract.id, milestoneId: milestone.id };
  const approvers = new Map<
    string,
    {
      id: string;
      type: "APPROVER";
      parentId: string;
      allowedEventTypes: string[];
      approvalRole: string;
      approvalLimitVnd?: string;
      canApprovePayment: boolean;
      status: string;
    }
  >();
  const approverParty = (actorId: string, role: string) => {
    const id = `approver:${actorId}`;
    approvers.set(id, {
      id,
      type: "APPROVER",
      parentId: contract.buyerId,
      allowedEventTypes: ["APPROVAL", "REJECTION"],
      approvalRole: role,
      approvalLimitVnd: snapshot.parties.buyer.approvalLimitVnd,
      canApprovePayment: true,
      status: "ACTIVE",
    });
    return id;
  };
  const signedAt =
    snapshot.signatures
      .map((signature) => signature.signedAt)
      .sort()
      .at(-1) ?? snapshot.document.sealedAt;
  if (terms.requiredEvents.includes("CONTRACT_SIGNED"))
    events.push({
      ...context,
      id: `${milestone.id}:signed`,
      occurredAt: signedAt,
      type: "CONTRACT_SIGNED",
      status: "CONFIRMED",
      actorPartyId: contract.buyerId,
      documentId: snapshot.document.id,
    });
  const relevant = records.filter(
    (event) => event.milestoneId === milestone.id,
  );
  const checks = evidenceChecks(relevant);
  const voided = new Set(
    relevant.flatMap((event) =>
      event.kind === "EXCEPTION_DECIDED" && event.approved
        ? relevant.flatMap((proposal) =>
            proposal.kind === "EXCEPTION_PROPOSED" &&
            proposal.id === event.exceptionId
              ? [proposal.eventId]
              : [],
          )
        : [],
    ),
  );
  for (const event of relevant) {
    if (event.origin === "DATA_PACK") continue;
    const info = { ...context, id: event.id, occurredAt: event.createdAt };
    if (
      event.kind === "EVIDENCE" &&
      checks.get(event.id)?.accepted &&
      event.documentId &&
      event.eventType !== "OTHER"
    )
      events.push({
        ...info,
        occurredAt: event.effectiveAt ?? info.occurredAt,
        type: event.eventType,
        status: "CONFIRMED",
        actorPartyId: event.organizationId,
        documentId: event.documentId,
      });
    else if (event.kind === "APPROVAL" || event.kind === "REJECTION")
      events.push({
        ...info,
        type: event.kind,
        status: event.kind === "APPROVAL" ? "APPROVED" : "REJECTED",
        actorPartyId: approverParty(event.actorId, event.actorRole),
      });
    else if (event.kind === "DISPUTE_OPENED")
      events.push({
        ...info,
        type: event.kind,
        status: "OPEN",
        actorPartyId: event.organizationId,
      });
    else if (event.kind === "DISPUTE_RESOLVED")
      events.push({
        ...info,
        type: event.kind,
        status: "RESOLVED",
        actorPartyId: event.organizationId,
        referenceEventId: event.disputeId,
      });
  }
  const approver = simulation?.evidenceTypes ? undefined : simulation?.actor;
  if (
    approver &&
    approver.organizationId === contract.buyerId &&
    terms.approvalRoles.includes(approver.role) &&
    milestone.status === "WAITING_APPROVAL" &&
    milestone.pending.some(
      (item) =>
        item.kind === "APPROVAL" &&
        item.subject === approver.role &&
        item.state === "BLOCKING",
    )
  ) {
    events.push({
      ...context,
      id: `${milestone.id}:preview`,
      occurredAt: new Date().toISOString(),
      type: "APPROVAL",
      status: "APPROVED",
      actorPartyId: approverParty(approver.id, approver.role),
    });
  }
  if (simulation?.evidenceTypes) {
    const proposedAt = new Date().toISOString();
    for (const type of simulation.evidenceTypes) {
      events.push({
        ...context,
        type,
        id: `${milestone.id}:preview:${type}`,
        occurredAt: simulation.acceptance?.eventTypes.includes(type)
          ? simulation.acceptance.requestedAt
          : proposedAt,
        documentId: `preview:${type}`,
        status: "CONFIRMED",
        actorPartyId: simulation.actor.organizationId,
      });
    }
  }
  // Stable input order lets Decision deduplicate retries by its facts hash.
  events.sort(
    (a, b) =>
      a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
  );
  return {
    schema: "SCW_MILESTONE_FACTS_V1",
    dryRun: !!simulation,
    ruleSet: snapshot.ruleSet,
    contract: {
      id: contract.id,
      valueVnd: contract.valueVnd,
      signedOn: businessDate(sealedAt),
      autoReleaseAllowed,
      buyerId: contract.buyerId,
      supplierId: contract.supplierId,
    },
    milestone: {
      id: milestone.id,
      sequence: terms.sequence,
      type: terms.type,
      ...milestonePolicy,
      due: milestone.dueDate ?? terms.due,
      percent: terms.percent,
      plannedVnd: terms.plannedVnd,
      requiredEvents: terms.requiredEvents,
      approvalRoles: terms.approvalRoles,
      latePenalty: terms.latePenalty ?? false,
      graceDays: terms.graceDays ?? 0,
      penaltyRatePct: terms.penaltyRatePct ?? "0",
      maxPenaltyPct: terms.maxPenaltyPct ?? "0",
    },
    events,
    parties: [
      {
        id: contract.buyerId,
        type: "BUYER",
        allowedEventTypes: buyerEvents,
        approvalRole: "",
        canApprovePayment: false,
        status: "ACTIVE",
      },
      {
        id: contract.supplierId,
        type: "SUPPLIER",
        allowedEventTypes: supplierEvents,
        approvalRole: "",
        canApprovePayment: false,
        status: "ACTIVE",
      },
      ...approvers.values(),
    ],
    voidedEventIds: events
      .filter(({ id }) => voided.has(id))
      .map(({ id }) => id),
  };
}

@Injectable()
export class MilestoneEvaluationService implements OnModuleDestroy {
  private readonly logger = new Logger(MilestoneEvaluationService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private readonly retryAfter = new Map<string, number>();

  constructor(
    @Inject(Repository) private readonly repository: Repository,
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
  ) {}

  start() {
    if (
      !process.env.EXECUTION_DECISION_KEY ||
      !process.env.DECISION_URL ||
      this.timer
    )
      return;
    this.timer = setInterval(() => void this.tick(), 2000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async preview(actor: Actor, id: string, evidenceTypes?: string[]) {
    const { milestone, contract } = await this.executions.readMilestone(
      actor,
      id,
    );
    if (
      contract.origin === "APP" &&
      !signedEvaluationPolicy(contract.snapshot, milestone.sequence)
    )
      throw new ConflictException("SIGNED_FACTS_UNAVAILABLE");
    if (locked.has(milestone.status) && milestone.decision)
      return milestone.decision;
    const events = (await this.repository.list(EVENTS)) as StoredEvent[];
    const acceptance =
      evidenceTypes?.length && actor.organizationId === contract.buyerId
        ? openAcceptance(
            (await this.repository.list(
              ACCEPTANCE_REQUESTS,
            )) as AcceptanceRequest[],
            id,
          )
        : undefined;
    return this.evaluate(contract, milestone, events, {
      actor,
      evidenceTypes,
      acceptance,
    });
  }

  private async evaluate(
    contract: ContractRecord,
    milestone: MilestoneRecord,
    events: StoredEvent[],
    simulation?: Simulation,
  ) {
    const key = process.env.EXECUTION_DECISION_KEY;
    if (!key) throw new ConflictException("EVALUATION_NOT_CONFIGURED");
    const facts = evaluationFacts(contract, milestone, events, simulation);
    const members =
      contract.snapshot?.members?.map(({ userId, side, milestones }) => ({
        userId,
        side,
        milestones: milestones ?? null,
      })) ?? [];
    const result = await ServiceClient.fromEnv("decision", {
      timeoutMs: 2000,
      retries: 0,
    }).post<
      MilestoneDecision & {
        milestoneId: string;
        contractId: string;
        reproducibility?: { decisionSha256: string };
      }
    >("/internal/execution/evaluations", {
      headers: { "x-execution-key": key },
      body: { facts, notification: { members } },
    });
    if (
      result.milestoneId !== milestone.id ||
      result.contractId !== contract.id ||
      result.persisted === !!simulation ||
      !["HOLD", "REJECT", "RELEASE", "PENALTY"].includes(result.decision) ||
      ![
        result.amounts?.plannedVnd,
        result.amounts?.penaltyVnd,
        result.amounts?.payableVnd,
      ].every((value) => typeof value === "string" && /^\d+$/.test(value)) ||
      result.amounts.plannedVnd !== milestone.plannedVnd ||
      BigInt(result.amounts.payableVnd) > BigInt(milestone.plannedVnd) ||
      (!simulation &&
        (!result.evaluationId ||
          !/^[a-f0-9]{64}$/.test(result.reproducibility?.decisionSha256 ?? "")))
    )
      throw new BadGatewayException("INVALID_DECISION");
    const {
      decision,
      reasonCode,
      milestoneStatus,
      amounts,
      evaluatedAt,
      evaluationId,
      persisted,
    } = result;
    return {
      decision,
      reasonCode,
      milestoneStatus,
      amounts,
      evaluatedAt,
      evaluationId,
      persisted,
      decisionSha256: result.reproducibility?.decisionSha256,
    };
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const contracts = new Map(
        ((await this.repository.list(CONTRACTS)) as ContractRecord[])
          .filter(
            ({ snapshot, lifecycle, origin }) =>
              snapshot && lifecycle === "ACTIVE" && origin === "APP",
          )
          .map((contract) => [contract.id, contract]),
      );
      const candidates = (
        (await this.repository.list(MILESTONES)) as MilestoneRecord[]
      )
        .filter(
          (m) =>
            contracts.has(m.contractId) &&
            // Without signed evaluation facts the milestone can never be evaluated.
            !!signedEvaluationPolicy(
              contracts.get(m.contractId)!.snapshot,
              m.sequence,
            ) &&
            !locked.has(m.status) &&
            (m.version !== m.decisionVersion || !m.decision?.decisionSha256) &&
            (this.retryAfter.get(m.id) ?? 0) <= Date.now(),
        )
        // Milestones that never failed go first, then the longest waiting: otherwise a few dozen
        // permanently failing ones fill every batch and newer milestones are never evaluated.
        .sort(
          (a, b) =>
            (this.retryAfter.get(a.id) ?? 0) - (this.retryAfter.get(b.id) ?? 0),
        )
        .slice(0, 6);
      if (!candidates.length) return;
      const events = (await this.repository.list(EVENTS)) as StoredEvent[];
      await Promise.all(
        candidates.map(async (milestone) => {
          try {
            const contract = contracts.get(milestone.contractId)!;
            if (await this.reopenLegacyEvidence(milestone, events)) return;
            const decision = await this.evaluate(contract, milestone, events);
            await this.apply(milestone, contract, decision);
            this.retryAfter.delete(milestone.id);
          } catch (error) {
            this.retryAfter.set(milestone.id, Date.now() + 10_000);
            this.logger.warn(
              `Evaluation pending for ${milestone.id}: ${error instanceof Error ? error.message : "UNKNOWN"}`,
            );
          }
        }),
      );
    } catch (error) {
      this.logger.warn(
        error instanceof Error
          ? error.message
          : "Cannot read milestones for evaluation",
      );
    } finally {
      this.running = false;
    }
  }

  private async reopenLegacyEvidence(
    source: MilestoneRecord,
    events: StoredEvent[],
  ) {
    if (process.env.EXECUTION_REQUIRE_EVIDENCE_FILES !== "true") return false;
    const rows = events.filter(
      (event) => event.milestoneId === source.id && event.kind === "EVIDENCE",
    );
    const subjects = source.pending
      .filter(
        ({ kind, state, subject }) =>
          kind === "EVIDENCE" &&
          state === "DONE" &&
          rows.some(
            (row) =>
              row.eventType === subject &&
              row.verificationStatus === "UNVERIFIED",
          ) &&
          !rows.some((row) => row.eventType === subject && row.documentId),
      )
      .map(({ subject }) => subject);
    if (!subjects.length) return false;
    return this.repository.transact([MILESTONES], (tables) => {
      const milestone = (tables[MILESTONES] as MilestoneRecord[]).find(
        ({ id }) => id === source.id,
      );
      if (
        !milestone ||
        milestone.version !== source.version ||
        locked.has(milestone.status)
      )
        return false;
      for (const item of milestone.pending) {
        if (item.kind === "EVIDENCE" && subjects.includes(item.subject))
          item.state = "BLOCKING";
      }
      milestone.version++;
      milestone.updatedAt = new Date().toISOString();
      updateMilestoneStatus(milestone);
      return true;
    });
  }

  private async apply(
    source: MilestoneRecord,
    contract: ContractRecord,
    decision: MilestoneDecision,
  ) {
    const now = new Date().toISOString();
    await this.repository.transact(
      [MILESTONES],
      (tables) => {
        const milestone = (tables[MILESTONES] as MilestoneRecord[]).find(
          ({ id }) => id === source.id,
        );
        if (
          !milestone ||
          milestone.version !== source.version ||
          (milestone.decisionVersion === source.version &&
            !!milestone.decision?.decisionSha256) ||
          locked.has(milestone.status)
        )
          return false;
        milestone.decision = decision;
        milestone.decisionVersion = source.version;
        milestone.updatedAt = now;
        milestone.pending = milestone.pending.filter(
          ({ kind }) => kind !== "PAYMENT",
        );
        if (decision.decision === "REJECT") milestone.status = "REJECTED";
        else if (
          (decision.decision === "RELEASE" ||
            decision.decision === "PENALTY") &&
          BigInt(decision.amounts.payableVnd) > 0n &&
          milestone.pending.every(({ state }) => state === "DONE")
        ) {
          milestone.status = "ELIGIBLE_FOR_PAYMENT";
          milestone.pending.push({
            key: "PAYMENT",
            kind: "PAYMENT",
            state: "BLOCKING",
            side: "BUYER",
            subject: "PAYMENT",
          });
        } else if (
          milestone.status === "PENDING_EVALUATION" ||
          milestone.status === "ELIGIBLE_FOR_PAYMENT"
        ) {
          milestone.status = "ON_HOLD";
        }
        return true;
      },
      (saved) =>
        saved
          ? [
              {
                id: randomUUID(),
                version: 1,
                createdAt: now,
                updatedAt: now,
                organizationId: contract.buyerId,
                action: "EVALUATE_MILESTONE",
                resource: MILESTONES,
                recordId: source.id,
                evaluationId: decision.evaluationId,
              },
            ]
          : [],
    );
  }
}
