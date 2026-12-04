import type { Actor, RecordEntity } from "@sc/nest-common";
import type { AcceptanceRequest } from "./acceptance";
import { businessDate } from "./business-date";
import type { ContractRecord } from "./contracts";
import type { Milestone, PendingItem } from "./milestones";

type TaskKind =
  | "SUBMIT_EVIDENCE"
  | "RESUBMIT_EVIDENCE"
  | "APPROVE_PAYMENT"
  | "RESOLVE_DISPUTE"
  | "REVIEW_EXCEPTION"
  | "DECIDE_EXCEPTION"
  | "TRANSFER_PAYMENT"
  | "REVIEW_AMENDMENT"
  | "ACCEPTANCE_OVERDUE"
  | "LIQUIDATE_CONTRACT"
  | "REVIEW_LIQUIDATION"
  | "FOLLOW_UP";
type TaskGroup = "MINE" | "UPCOMING" | "WAITING";

const GROUP_ORDER: Record<TaskGroup, number> = {
  MINE: 0,
  UPCOMING: 1,
  WAITING: 2,
};

function myTask(
  item: PendingItem,
  actor: Actor,
  contract: ContractRecord,
): TaskKind | undefined {
  const orgId = item.side === "BUYER" ? contract.buyerId : contract.supplierId;
  if (actor.organizationId !== orgId) return;
  const recorder = item.side === "BUYER" ? "LEGAL_REVIEWER" : "SUPPLIER";
  switch (item.kind) {
    case "EVIDENCE":
    case "UNAUTHORIZED":
      if (actor.role === recorder) return "SUBMIT_EVIDENCE";
      break;
    case "APPROVAL":
      if (actor.role === item.subject) return "APPROVE_PAYMENT";
      break;
    case "DISPUTE":
      if (actor.role === "CONTRACT_OWNER" || actor.role === "LEGAL_REVIEWER")
        return "RESOLVE_DISPUTE";
      break;
    case "DATA_ISSUE":
      if (actor.role === "CONTRACT_OWNER") return "REVIEW_EXCEPTION";
      break;
    case "PAYMENT":
      if (actor.role === "FINANCE_APPROVER") return "TRANSFER_PAYMENT";
      break;
  }
}

function taskRow(
  contract: ContractRecord,
  milestone: Milestone,
  kind: TaskKind,
  group: TaskGroup,
  conditions: PendingItem[],
) {
  return {
    id: `${kind}:${milestone.id}`,
    kind,
    group,
    contractId: contract.id,
    contractTitle: contract.title,
    milestoneId: milestone.id,
    sequence: milestone.sequence,
    dueDate: milestone.dueDate,
    conditions,
  };
}

function openProposals(events: RecordEntity[], actorId: string) {
  const decided = new Set(
    events
      .filter((event) => event.kind === "EXCEPTION_DECIDED")
      .map((event) => event.exceptionId),
  );
  const proposals = new Map<string, string[]>();
  for (const event of events) {
    if (
      event.kind !== "EXCEPTION_PROPOSED" ||
      event.actorId === actorId ||
      decided.has(event.id) ||
      typeof event.milestoneId !== "string"
    )
      continue;
    const current = proposals.get(event.milestoneId);
    if (current) current.push(event.id);
    else proposals.set(event.milestoneId, [event.id]);
  }
  return proposals;
}

export function taskInbox(
  actor: Actor,
  contracts: ContractRecord[],
  milestones: Milestone[],
  events: RecordEntity[],
  requests: AcceptanceRequest[] = [],
) {
  const proposals = openProposals(events, actor.id);
  const active = new Map(
    contracts
      .filter((contract) => contract.lifecycle === "ACTIVE")
      .map((contract) => [contract.id, contract]),
  );
  const rows: ReturnType<typeof taskRow>[] = [];
  const today = businessDate(new Date());
  for (const contract of active.values()) {
    if (contract.origin === "DATA_PACK") continue;
    const items = milestones.filter(
      ({ contractId }) => contractId === contract.id,
    );
    if (!items.length) continue;
    const pendingAmendment = contract.amendments?.some(
      ({ state }) => state === "PROPOSED",
    );
    const pendingLiquidation =
      contract.liquidations?.at(-1)?.state === "PROPOSED";
    if (
      actor.role === "SUPPLIER" &&
      actor.organizationId === contract.supplierId
    ) {
      if (pendingAmendment)
        rows.push({
          ...taskRow(contract, items[0], "REVIEW_AMENDMENT", "MINE", []),
          dueDate: null,
        });
      if (pendingLiquidation)
        rows.push({
          ...taskRow(contract, items[0], "REVIEW_LIQUIDATION", "MINE", []),
          dueDate: null,
        });
    }
    if (
      actor.organizationId === contract.buyerId &&
      ["CONTRACT_OWNER", "LEGAL_REVIEWER"].includes(actor.role) &&
      !pendingAmendment &&
      !pendingLiquidation &&
      items.every(
        (item) =>
          item.status === "REJECTED" ||
          (item.status === "COMPLETED" && !!item.payment),
      )
    )
      rows.push({
        ...taskRow(contract, items[0], "LIQUIDATE_CONTRACT", "MINE", []),
        dueDate: null,
      });
  }
  const overdue = new Map(
    requests
      .filter(({ state, respondBy }) => state === "OPEN" && respondBy < today)
      .map((item) => [item.milestoneId, item]),
  );
  for (const milestone of milestones) {
    const contract = active.get(milestone.contractId);
    if (!contract || ["COMPLETED", "REJECTED"].includes(milestone.status))
      continue;
    const request = overdue.get(milestone.id);
    if (
      request &&
      actor.role === "ADMIN_AUDITOR" &&
      actor.organizationId === contract.buyerId
    )
      rows.push({
        ...taskRow(contract, milestone, "ACCEPTANCE_OVERDUE", "MINE", []),
        dueDate: request.respondBy,
      });
    if (
      actor.role === "ADMIN_AUDITOR" &&
      actor.organizationId === contract.buyerId &&
      milestone.status !== "PAYMENT_REQUESTED"
    ) {
      for (const proposalId of proposals.get(milestone.id) ?? []) {
        rows.push({
          ...taskRow(contract, milestone, "DECIDE_EXCEPTION", "MINE", []),
          id: `decide:${proposalId}`,
          dueDate: null,
        });
      }
    }
    const blocking: PendingItem[] = [];
    const mine = new Map<TaskKind, PendingItem[]>();
    for (const item of milestone.pending) {
      if (item.state === "DONE") continue;
      if (item.state === "BLOCKING") blocking.push(item);
      const kind = myTask(item, actor, contract);
      if (kind) mine.set(kind, [...(mine.get(kind) ?? []), item]);
    }
    let mineNow = false;
    for (const [kind, items] of mine) {
      const now = items.some((item) => item.state === "BLOCKING");
      if (!now && (kind === "TRANSFER_PAYMENT" || kind === "REVIEW_EXCEPTION"))
        continue;
      mineNow ||= now;
      const task =
        kind === "SUBMIT_EVIDENCE" &&
        items.some((item) => item.kind === "UNAUTHORIZED")
          ? "RESUBMIT_EVIDENCE"
          : kind;
      rows.push(
        taskRow(contract, milestone, task, now ? "MINE" : "UPCOMING", items),
      );
    }
    if (
      !mineNow &&
      blocking.length &&
      ["CONTRACT_OWNER", "LEGAL_REVIEWER", "SUPPLIER"].includes(actor.role)
    ) {
      rows.push(taskRow(contract, milestone, "FOLLOW_UP", "WAITING", blocking));
    }
  }
  return rows.sort(
    (a, b) =>
      GROUP_ORDER[a.group] - GROUP_ORDER[b.group] ||
      Number(a.kind === "TRANSFER_PAYMENT") -
        Number(b.kind === "TRANSFER_PAYMENT") ||
      (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") ||
      a.id.localeCompare(b.id),
  );
}
