import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  Repository,
  can,
  runList,
  type Actor,
  type ListQuery,
  type ListSpec,
} from "@sc/nest-common";
import {
  ACCEPTANCE_REQUESTS,
  CONTRACTS,
  contractRow,
  type ContractRecord,
} from "./contracts";
import { EVENTS } from "./datapack-event";
import {
  initializeImportedConditions,
  MILESTONES,
  milestoneRow,
  type MilestoneRecord,
} from "./milestones";
import { taskInbox } from "./tasks";
import { signedEvaluationPolicy } from "./signed-evaluation-policy";
import type { AcceptanceRequest } from "./acceptance";

const contractList: ListSpec<ReturnType<typeof contractRow>> = {
  fields: { id: { value: (row) => row.id, sort: true } },
  defaultSort: { by: "id", order: "asc" },
  search: (row) => [
    row.id,
    row.code,
    row.title,
    row.buyer.name,
    row.supplier.name,
  ],
};

export function canSee(contract: ContractRecord, actor: Actor) {
  if (!can(actor.role, "contracts:read")) return false;
  if (actor.role === "ADMIN_AUDITOR") {
    return [contract.buyerId, contract.supplierId].includes(
      actor.organizationId,
    );
  }
  const side = actor.role === "SUPPLIER" ? "SUPPLIER" : "BUYER";
  const partyId = side === "SUPPLIER" ? contract.supplierId : contract.buyerId;
  return (
    partyId === actor.organizationId &&
    contract.members.some(
      (member) => member.userId === actor.id && member.side === side,
    )
  );
}

@Injectable()
export class ExecutionsService {
  constructor(@Inject(Repository) private readonly repository: Repository) {}

  async list(actor: Actor, query: ListQuery) {
    const contracts = (await this.repository.list(
      CONTRACTS,
    )) as ContractRecord[];
    const visible = contracts.filter((contract) => canSee(contract, actor));
    const { items, total, page, limit, totalPages } = runList(
      visible.map(contractRow),
      { ...query, limit: query.limit ?? 20 },
      contractList,
    );
    return {
      items,
      total,
      page,
      limit,
      totalPages,
      organizationName: actor.roleChipOrganization,
    };
  }

  async get(actor: Actor, contractId: string) {
    const contract = await this.readContract(actor, contractId);
    const signed = contract.snapshot;
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    return {
      contract: {
        ...contractRow(contract),
        ...(signed && {
          binding: {
            ruleSetId: signed.ruleSet.id,
            ruleSetVersion: signed.ruleSet.version,
            documentSha256: signed.document.sha256,
            sealedAt: signed.document.sealedAt,
          },
        }),
      },
      milestones: milestones
        .filter((milestone) => milestone.contractId === contract.id)
        .sort((a, b) => a.sequence - b.sequence)
        .map((milestone) => {
          initializeImportedConditions(milestone, signed);
          return milestoneRow(milestone);
        }),
    };
  }

  async getMembers(actor: Actor, contractId: string) {
    const contract = await this.readContract(actor, contractId);
    const members = contract.snapshot
      ? contract.snapshot.members.map(({ userId, side, duty, milestones }) => ({
          userId,
          side,
          duty,
          milestones: milestones ?? null,
        }))
      : contract.members.map(({ userId, side }) => ({
          userId,
          side,
          duty: null,
          milestones: null,
        }));
    return { contractId: contract.id, members };
  }

  async getMilestone(actor: Actor, id: string) {
    const { milestone } = await this.readMilestone(actor, id);
    return milestoneRow(milestone);
  }

  async readMilestone(actor: Actor, id: string) {
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    const milestone = milestones.find((item) => item.id === id);
    if (!milestone) throw new NotFoundException("MILESTONE_NOT_FOUND");
    const contract = await this.readContract(actor, milestone.contractId);
    initializeImportedConditions(milestone, contract.snapshot);
    return { milestone, contract };
  }

  async getPaymentEligibility(actor: Actor, id: string) {
    const { milestone, contract } = await this.readMilestone(actor, id);
    if (actor.organizationId !== contract.buyerId) {
      throw new ForbiddenException("BUYER_ONLY");
    }
    const { status, pending } = milestone;
    return {
      milestoneId: id,
      contractId: contract.id,
      status,
      eligible:
        contract.lifecycle === "ACTIVE" &&
        (contract.origin !== "APP" ||
          !!signedEvaluationPolicy(contract.snapshot, milestone.sequence)) &&
        (status === "ELIGIBLE_FOR_PAYMENT" || status === "PAID_WITH_PENALTY") &&
        !pending.some(
          ({ state, kind }) => state === "BLOCKING" && kind !== "PAYMENT",
        ),
    };
  }

  async listTasks(actor: Actor, query: ListQuery) {
    const contracts = (await this.repository.list(
      CONTRACTS,
    )) as ContractRecord[];
    const visible = contracts.filter((contract) => canSee(contract, actor));
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    const snapshots = new Map(
      visible.map((contract) => [contract.id, contract.snapshot]),
    );
    for (const milestone of milestones) {
      initializeImportedConditions(
        milestone,
        snapshots.get(milestone.contractId),
      );
    }
    const events =
      visible.length &&
      actor.role === "ADMIN_AUDITOR" &&
      can(actor.role, "exceptions:decide")
        ? await this.repository.list(EVENTS)
        : [];
    const requests = visible.length
      ? ((await this.repository.list(
          ACCEPTANCE_REQUESTS,
        )) as AcceptanceRequest[])
      : [];
    const tasks = taskInbox(actor, visible, milestones, events, requests);
    const limit = query.limit ?? 20;
    const totalPages = Math.max(1, Math.ceil(tasks.length / limit));
    const page = Math.min(query.page ?? 1, totalPages);
    return {
      items: tasks.slice((page - 1) * limit, page * limit),
      total: tasks.length,
      page,
      limit,
      totalPages,
    };
  }

  async readContract(actor: Actor, contractId: string) {
    const contracts = (await this.repository.list(
      CONTRACTS,
    )) as ContractRecord[];
    const contract = contracts.find(({ id }) => id === contractId);
    if (!contract) throw new NotFoundException("CONTRACT_NOT_FOUND");
    if (!canSee(contract, actor)) {
      throw new ForbiddenException("CONTRACT_ACCESS_DENIED");
    }

    return contract;
  }
}
