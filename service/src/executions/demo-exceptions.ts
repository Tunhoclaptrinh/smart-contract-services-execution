import type { Repository } from "@sc/nest-common";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { EVENTS, type DataPackEvent } from "./datapack-event";
import { MILESTONES, type MilestoneRecord } from "./milestones";

const contractId = "TV4-EXCEPTION-DEMO";

export async function seedDemoExceptions(repository: Repository) {
  const now = new Date().toISOString();
  const metadata = { createdAt: now, updatedAt: now, version: 1 };
  await repository.transact([CONTRACTS, MILESTONES, EVENTS], (tables) => {
    if (tables[CONTRACTS].some(({ id }) => id === contractId)) return;
    const contract: ContractRecord = {
      ...metadata,
      id: contractId,
      code: contractId,
      title: "Demo TV4 · Ngoại lệ chứng từ",
      type: "GOODS_SUPPLY",
      valueVnd: "2000000",
      startDate: now.slice(0, 10),
      endDate: now.slice(0, 10),
      buyerId: "B010",
      buyerName: "Nova An",
      supplierId: "S015",
      supplierName: "Phú Minh",
      origin: "SEED",
      lifecycle: "ACTIVE",
      members: [
        { userId: "u-owner", side: "BUYER" },
        { userId: "u-supplier", side: "SUPPLIER" },
      ],
    };
    tables[CONTRACTS].push(contract);
    for (const sequence of [1, 2]) {
      const milestoneId = `${contractId}:${sequence}`;
      const milestone: MilestoneRecord = {
        ...metadata,
        id: milestoneId,
        contractId,
        sequence,
        type: "DELIVERY",
        name: "DELIVERY",
        dueDate: null,
        plannedVnd: "1000000",
        status: "ON_HOLD",
        pending: [
          {
            key: "EVENT:DELIVERY",
            kind: "UNAUTHORIZED",
            subject: "DELIVERY",
            side: "SUPPLIER",
            state: "BLOCKING",
          },
        ],
      };
      const event: DataPackEvent = {
        ...metadata,
        id: `${milestoneId}:DELIVERY`,
        kind: "HISTORICAL_EVIDENCE",
        origin: "DATA_PACK",
        contractId,
        milestoneId,
        organizationId: "B010",
        actorId: "u-owner",
        actorRole: "CONTRACT_OWNER",
        actorPartyType: "BUYER",
        eventType: "DELIVERY",
        eventStatus: "CONFIRMED",
        eventSource: "DEMO",
        sequence,
        exceptionCandidate: true,
        documentId: `BIEN-BAN-MAU-${sequence}`,
        amountVnd: null,
        referenceEventId: null,
        note: "Chứng từ mẫu do bên mua nộp sai thẩm quyền.",
      };
      tables[MILESTONES].push(milestone);
      tables[EVENTS].push(event);
    }
  });
}
