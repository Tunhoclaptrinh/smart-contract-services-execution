import type { Repository } from "@sc/nest-common";
import { CONTRACTS, type ContractRecord } from "./contracts";
import { demoMilestones } from "./demo-milestones";
import { MILESTONES, type MilestoneRecord } from "./milestones";

const demoBuyerId = "B010";
const demoSupplierId = "S015";

export async function seedDemoContracts(repository: Repository) {
  const now = new Date().toISOString();
  // Signed demo contracts CT0103 and CT0104 from CodeCash's domain/seed.ts.
  const signedContracts = [
    {
      id: "CT0103",
      title: "Cung cấp thiết bị mạng cho phòng lab",
      type: "GOODS_SUPPLY",
      valueVnd: "1850000000",
      startDate: "2026-08-28",
      endDate: "2027-01-31",
    },
    {
      id: "CT0104",
      title: "Bảo trì hạ tầng máy chủ năm 2026",
      type: "MAINTENANCE",
      valueVnd: "960000000",
      startDate: "2026-04-15",
      endDate: "2026-12-31",
    },
  ];
  const records: ContractRecord[] = signedContracts.map((contract) => ({
    ...contract,
    code: contract.id,
    version: 1,
    createdAt: now,
    updatedAt: now,
    buyerId: demoBuyerId,
    buyerName: "Nova An",
    supplierId: demoSupplierId,
    supplierName: "Phú Minh",
    origin: "SEED",
    lifecycle: "ACTIVE",
    members: [
      { userId: "u-owner", side: "BUYER" },
      { userId: "u-legal", side: "BUYER" },
      { userId: "u-finance", side: "BUYER" },
      { userId: "u-secondary", side: "BUYER" },
      { userId: "u-supplier", side: "SUPPLIER" },
    ],
  }));
  await repository.transact([CONTRACTS, MILESTONES], (tables) => {
    const contracts = tables[CONTRACTS];
    const milestones = tables[MILESTONES];
    for (const record of records) {
      if (!contracts.some(({ id }) => id === record.id)) contracts.push(record);
    }

    const demoContractIds = new Set(
      contracts
        .filter(
          (contract) =>
            contract.origin === "SEED" &&
            contract.buyerId === demoBuyerId &&
            contract.supplierId === demoSupplierId,
        )
        .map(({ id }) => id),
    );
    for (const milestone of demoMilestones) {
      if (!demoContractIds.has(milestone.contractId)) continue;
      if (
        milestones.some(
          (row) =>
            row.id === milestone.id ||
            (row.contractId === milestone.contractId &&
              row.sequence === milestone.sequence),
        )
      ) {
        continue;
      }
      const record: MilestoneRecord = {
        ...milestone,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      milestones.push(record);
    }
  });
}
