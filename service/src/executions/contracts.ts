import type { ContractPackageV1, RecordEntity } from "@sc/nest-common";
import type { Amendment, Liquidation } from "./contract-lifecycle";

export const CONTRACTS = "contracts";
export const ACCEPTANCE_REQUESTS = "acceptance-requests";

export interface ContractRecord extends RecordEntity {
  organizationId?: never;
  code: string;
  title: string;
  type: string;
  origin: "DATA_PACK" | "SEED" | "APP";
  buyerId: string;
  buyerName: string;
  supplierId: string;
  supplierName: string;
  valueVnd: string;
  startDate: string;
  endDate: string;
  lifecycle: "ACTIVE" | "CLOSED";
  members: Array<{ userId: string; side: "BUYER" | "SUPPLIER" }>;
  snapshot?: ContractPackageV1;
  amendedEndDate?: string;
  liquidatedAt?: string;
  amendments?: Amendment[];
  liquidations?: Liquidation[];
}

export function contractRow(contract: ContractRecord) {
  return {
    id: contract.id,
    code: contract.code,
    title: contract.title,
    type: contract.type,
    origin: contract.origin,
    buyer: { id: contract.buyerId, name: contract.buyerName },
    supplier: { id: contract.supplierId, name: contract.supplierName },
    valueVnd: contract.valueVnd,
    startDate: contract.startDate,
    endDate: contract.endDate,
    effectiveEndDate: contract.amendedEndDate ?? contract.endDate,
    liquidatedAt: contract.liquidatedAt ?? null,
    lifecycle: contract.lifecycle,
  };
}
