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
import { CONTRACTS, contractRow, type ContractRecord } from "./contracts";
import { MILESTONES, milestoneRow, type MilestoneRecord } from "./milestones";
import { taskInbox } from "./tasks";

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
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    return {
      contract: contractRow(contract),
      milestones: milestones
        .filter((milestone) => milestone.contractId === contract.id)
        .sort((a, b) => a.sequence - b.sequence)
        .map(milestoneRow),
    };
  }

  async getMilestone(actor: Actor, id: string) {
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    const milestone = milestones.find((item) => item.id === id);
    if (!milestone) throw new NotFoundException("MILESTONE_NOT_FOUND");
    await this.readContract(actor, milestone.contractId);
    return milestoneRow(milestone);
  }

  async listTasks(actor: Actor, query: ListQuery) {
    const contracts = (await this.repository.list(
      CONTRACTS,
    )) as ContractRecord[];
    const visible = contracts.filter((contract) => canSee(contract, actor));
    const milestones = (await this.repository.list(
      MILESTONES,
    )) as MilestoneRecord[];
    const tasks = taskInbox(actor, visible, milestones);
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

  private async readContract(actor: Actor, contractId: string) {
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
