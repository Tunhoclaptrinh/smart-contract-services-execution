import { millionToVnd, type Repository } from "@sc/nest-common";
import { createHash, randomUUID } from "node:crypto";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { EVENTS, type DataPackEvent } from "./datapack-event";
import {
  evidenceCondition,
  MILESTONES,
  type MilestoneRecord,
  type PendingItem,
} from "./milestones";

type Row = Record<string, string>;
interface Evaluation {
  status: MilestoneRecord["status"];
  decision: string;
  reason_code: string;
  evidence: string[];
  missing: string[];
  unauthorized: string[];
  issues?: string[];
  open_dispute_ids: string[];
  valid_rejection_count: number;
  valid_approval_count: number;
  quorum: number;
}

interface DataPack {
  contracts: Record<string, Row>;
  milestones: Record<string, Row>;
  parties: Record<string, Row>;
  events: Row[];
  evaluations: Record<string, Evaluation>;
}

const historicalKinds = new Map<string, DataPackEvent["kind"]>([
  ["APPROVAL", "APPROVAL"],
  ["REJECTION", "REJECTION"],
  ["DISPUTE_OPENED", "DISPUTE_OPENED"],
  ["DISPUTE_RESOLVED", "DISPUTE_RESOLVED"],
]);
const statuses = new Set([
  "WAITING_EVIDENCE",
  "WAITING_APPROVAL",
  "ON_HOLD",
  "REJECTED",
  "ELIGIBLE_FOR_PAYMENT",
  "PAID_WITH_PENALTY",
]);

function synthetic(row: Row) {
  if (row.data_is_synthetic !== "TRUE")
    throw new Error("DATA_PACK_NOT_SYNTHETIC");
  return row;
}

function timestamp(value: string) {
  // The pack stores Vietnam local time without an offset.
  return new Date(`${value}+07:00`).toISOString();
}

function termsList(value: string) {
  return [
    ...new Set(
      value
        .split(";")
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

function seedContract(row: Row, parties: DataPack["parties"]): ContractRecord {
  const contract = synthetic(row);
  const buyer = parties[contract.buyer_id];
  const supplier = parties[contract.supplier_id];
  const createdAt = timestamp(`${contract.signing_date}T00:00:00`);
  const approvers = Object.values(parties)
    .filter(
      (party) =>
        party.parent_party_id === buyer.party_id &&
        party.party_type === "APPROVER",
    )
    .map(({ party_id }) => party_id);
  if (buyer.party_id === "B010") approvers.push("u-owner");
  const supplierUser =
    supplier.party_id === "S015" ? "u-supplier" : `u-${supplier.party_id}`;
  return {
    id: contract.contract_id,
    code: contract.contract_id,
    version: 1,
    createdAt,
    updatedAt: createdAt,
    title: contract.contract_title,
    type: contract.contract_type,
    buyerId: buyer.party_id,
    buyerName: buyer.party_name,
    supplierId: supplier.party_id,
    supplierName: supplier.party_name,
    valueVnd: millionToVnd(contract.contract_value_vnd_mn),
    startDate: contract.start_date,
    endDate: contract.end_date,
    origin: "DATA_PACK",
    lifecycle: "ACTIVE",
    members: [
      ...approvers.map((userId) => ({ userId, side: "BUYER" as const })),
      { userId: supplierUser, side: "SUPPLIER" },
    ],
  };
}

/** CodeCash responsibility conditions use the evidence and quorum already checked by the engine. */
function conditions(
  row: Row,
  result: Evaluation,
  events: Map<string, Row>,
  parties: DataPack["parties"],
) {
  const missing = new Set(result.missing);
  const unauthorized = new Set(
    result.unauthorized.map((id) => events.get(id)?.event_type),
  );
  const pending = termsList(row.required_event_types).flatMap(
    (eventType): PendingItem[] => {
      const condition = evidenceCondition(eventType);
      if (missing.has(eventType)) {
        if (unauthorized.has(eventType)) condition.kind = "UNAUTHORIZED";
        return [condition];
      }
      condition.state = "DONE";
      return unauthorized.has(eventType)
        ? [
            condition,
            {
              ...condition,
              key: `UNAUTHORIZED:${eventType}`,
              kind: "UNAUTHORIZED",
              state: "BLOCKING",
            },
          ]
        : [condition];
    },
  );
  const voted = new Set(
    result.evidence.flatMap((id) => {
      const event = events.get(id);
      return event?.event_type === "APPROVAL"
        ? [parties[event.actor_party_id]?.approval_role]
        : [];
    }),
  );
  const quorumMet = result.valid_approval_count >= result.quorum;
  for (const role of termsList(row.required_approval_roles)) {
    if (voted.has(role) || !quorumMet) {
      pending.push({
        key: `APPROVAL:${role}`,
        kind: "APPROVAL",
        state: voted.has(role) ? "DONE" : missing.size ? "WAITING" : "BLOCKING",
        side: "BUYER",
        subject: role,
      });
    }
  }
  for (const id of result.open_dispute_ids) {
    pending.push(blocker("DISPUTE", `DISPUTE:${id}`));
  }
  if (result.valid_rejection_count) pending.push(blocker("REJECTION"));
  if (result.reason_code === "UNRESOLVED_CONDITION")
    pending.push(blocker("DATA_ISSUE"));
  if (["RELEASE", "PENALTY"].includes(result.decision))
    pending.push(blocker("PAYMENT"));
  return pending;
}

function blocker(kind: PendingItem["kind"], key: string = kind): PendingItem {
  return { key, kind, side: "BUYER", subject: null, state: "BLOCKING" };
}

function seedMilestone(
  row: Row,
  contract: ContractRecord,
  result: Evaluation,
  events: Map<string, Row>,
  parties: DataPack["parties"],
): MilestoneRecord {
  synthetic(row);
  if (!statuses.has(result?.status))
    throw new Error(`DATA_PACK_STATUS_INVALID ${row.milestone_id}`);
  return {
    id: row.milestone_id,
    version: 1,
    createdAt: contract.createdAt,
    updatedAt: contract.createdAt,
    contractId: contract.id,
    sequence: Number(row.milestone_sequence),
    type: row.milestone_type,
    name: row.milestone_name,
    dueDate: row.due_date || null,
    plannedVnd: millionToVnd(row.planned_payment_vnd_mn),
    status: result.status,
    pending: conditions(row, result, events, parties),
  };
}

function seedEvent(
  row: Row,
  milestoneId: string,
  parties: DataPack["parties"],
  exceptionCandidate: boolean,
): DataPackEvent {
  synthetic(row);
  const kind = historicalKinds.get(row.event_type) ?? "HISTORICAL_EVIDENCE";
  const at = timestamp(row.event_timestamp);
  const party = parties[row.actor_party_id];
  return {
    id: row.event_id,
    origin: "DATA_PACK",
    kind,
    contractId: row.contract_id,
    milestoneId,
    version: 1,
    createdAt: at,
    updatedAt: at,
    actorId: row.actor_party_id,
    actorRole: row.actor_role,
    actorPartyType: row.actor_party_type,
    organizationId: party?.parent_party_id || row.actor_party_id,
    eventType: row.event_type,
    eventStatus: row.event_status,
    eventSource: row.event_source,
    ...(kind === "HISTORICAL_EVIDENCE" &&
      exceptionCandidate && { exceptionCandidate: true }),
    sequence: Number(row.contract_event_sequence),
    documentId: row.document_id || null,
    amountVnd: row.amount_vnd_mn ? millionToVnd(row.amount_vnd_mn) : null,
    referenceEventId: row.reference_event_id || null,
    ...(kind === "DISPUTE_RESOLVED" && { disputeId: row.reference_event_id }),
    note: row.event_note,
  };
}

/** The parent repo's earlier seed imported synthetic v1 packages with this document fingerprint. */
function isLegacySeed(stored: ContractRecord, contract: ContractRecord) {
  const document = stored.snapshot?.document;
  return (
    stored.origin === "APP" &&
    stored.buyerId === contract.buyerId &&
    stored.supplierId === contract.supplierId &&
    document?.id === `CTR-${contract.id}` &&
    document.sha256 === createHash("sha256").update(contract.id).digest("hex")
  );
}

export function seedDataPack(repository: Repository, pack: DataPack) {
  const contracts = new Map(
    Object.values(pack.contracts).map((row) => [
      row.contract_id,
      seedContract(row, pack.parties),
    ]),
  );
  const events = new Map(pack.events.map((row) => [row.event_id, row]));
  const flagged = new Set(
    Object.values(pack.evaluations).flatMap((result) => [
      ...result.unauthorized,
      ...(result.issues ?? []).flatMap((issue) => {
        const id = /^([A-Z]{2}-?[A-Z]*\d+):/.exec(issue)?.[1];
        return id ? [id] : [];
      }),
    ]),
  );
  const milestones = new Map(
    Object.values(pack.milestones).map((row) => [
      row.milestone_id,
      seedMilestone(
        row,
        contracts.get(row.contract_id)!,
        pack.evaluations[row.milestone_id],
        events,
        pack.parties,
      ),
    ]),
  );
  const sequences = new Set(
    [...milestones.values()].map((row) => `${row.contractId}:${row.sequence}`),
  );
  if (sequences.size !== milestones.size)
    throw new Error("DATA_PACK_DUPLICATE_MILESTONE_SEQUENCE");
  const now = new Date().toISOString();
  return repository.transact(
    [CONTRACTS, MILESTONES, EVENTS],
    (tables) => {
      const counts = { contracts: 0, milestones: 0, events: 0 };
      const storedContracts = new Map(
        (tables[CONTRACTS] as ContractRecord[]).map((row) => [row.id, row]),
      );
      const storedMilestones = new Map(
        (tables[MILESTONES] as MilestoneRecord[]).map((row) => [row.id, row]),
      );
      const bySequence = new Map(
        [...storedMilestones.values()].map((row) => [
          `${row.contractId}:${row.sequence}`,
          row,
        ]),
      );
      const storedEvents = new Map(tables[EVENTS].map((row) => [row.id, row]));
      const changedMilestoneIds = new Set(
        tables[EVENTS].filter((row) => row.origin !== "DATA_PACK").map(
          (row) => row.milestoneId,
        ),
      );
      const legacy = new Set<string>();

      for (const contract of contracts.values()) {
        const stored = storedContracts.get(contract.id);
        if (stored?.origin === "DATA_PACK") continue;
        if (stored) {
          if (!isLegacySeed(stored, contract))
            throw new Error(`DATA_PACK_CONTRACT_CONFLICT ${stored.id}`);
          legacy.add(stored.id);
          stored.origin = contract.origin;
          stored.members = contract.members;
          stored.version++;
          stored.updatedAt = now;
        } else {
          tables[CONTRACTS].push(contract);
        }
        counts.contracts++;
      }

      const milestoneIds = new Map<string, string>();
      for (const row of milestones.values()) {
        const prior = bySequence.get(`${row.contractId}:${row.sequence}`);
        const collision = storedMilestones.get(row.id);
        if (collision && collision !== prior)
          throw new Error(`DATA_PACK_MILESTONE_CONFLICT ${row.id}`);
        if (prior && legacy.has(row.contractId)) {
          if (
            prior.version !== 1 ||
            changedMilestoneIds.has(prior.id) ||
            prior.plannedVnd !== row.plannedVnd
          ) {
            throw new Error(`DATA_PACK_MILESTONE_CONFLICT ${prior.id}`);
          }
          Object.assign(prior, {
            status: row.status,
            pending: row.pending,
            name: row.name,
            updatedAt: now,
            version: prior.version + 1,
          });
          counts.milestones++;
        } else if (!prior) {
          tables[MILESTONES].push(row);
          counts.milestones++;
        }
        milestoneIds.set(row.id, prior?.id ?? row.id);
      }

      for (const row of events.values()) {
        const milestoneId = milestoneIds.get(row.milestone_id);
        if (
          !milestoneId ||
          milestones.get(row.milestone_id)?.contractId !== row.contract_id
        )
          throw new Error(`DATA_PACK_EVENT_MILESTONE_INVALID ${row.event_id}`);
        const prior = storedEvents.get(row.event_id);
        if (prior) {
          if (prior.origin !== "DATA_PACK" || prior.milestoneId !== milestoneId)
            throw new Error(`DATA_PACK_EVENT_CONFLICT ${prior.id}`);
          continue;
        }
        tables[EVENTS].push(
          seedEvent(row, milestoneId, pack.parties, flagged.has(row.event_id)),
        );
        counts.events++;
      }
      return counts;
    },
    (counts) =>
      Object.values(counts).some(Boolean)
        ? [
            {
              id: randomUUID(),
              version: 1,
              createdAt: now,
              updatedAt: now,
              action: "SEED_DATA_PACK",
              resource: MILESTONES,
              recordId: "DATA_PACK",
              counts,
            },
          ]
        : [],
  );
}
