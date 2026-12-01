import {
  ConflictException,
  Inject,
  Injectable,
  UnprocessableEntityException,
  type OnModuleDestroy,
} from "@nestjs/common";
import {
  canonical,
  consume,
  parseVnd,
  Repository,
  type ContractPackageV1,
  type EventBus,
} from "@sc/nest-common";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { randomUUID } from "node:crypto";
import { ContractPackageDto } from "./contract-package.dto";
import { CONTRACTS, type ContractRecord } from "./contracts";
import {
  initializeImportedConditions,
  MILESTONES,
  type MilestoneRecord,
} from "./milestones";

function validatePackage(input: unknown): ContractPackageV1 {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new UnprocessableEntityException("PACKAGE_INVALID");
  }
  const pkg = plainToInstance(ContractPackageDto, input);
  if (
    validateSync(pkg, { whitelist: true, forbidNonWhitelisted: true }).length
  ) {
    throw new UnprocessableEntityException("PACKAGE_INVALID");
  }
  const sequence = new Set(pkg.milestones.map((m) => m.sequence));
  const total = pkg.milestones.reduce(
    (sum, m) => sum + parseVnd(m.plannedVnd),
    0n,
  );
  if (
    pkg.parties.buyer.id === pkg.parties.supplier.id ||
    pkg.contract.start > pkg.contract.end ||
    sequence.size !== pkg.milestones.length ||
    total !== parseVnd(pkg.contract.valueVnd)
  ) {
    throw new UnprocessableEntityException("PACKAGE_INVALID");
  }
  return instanceToPlain(pkg, {
    exposeUnsetFields: false,
  }) as unknown as ContractPackageV1;
}

@Injectable()
export class ContractImportsService implements OnModuleDestroy {
  private bus?: EventBus;

  constructor(@Inject(Repository) private readonly repository: Repository) {}

  async subscribe(bus: EventBus) {
    this.bus = bus;
    await consume(bus, this.repository, {
      queue: "execution.contracts",
      types: ["contract.activated"],
      handle: async (event) => {
        const pkg = validatePackage(event.data.package);
        if (
          event.source !== "signing" ||
          event.version !== 1 ||
          event.subject.id !== pkg.contract.id
        ) {
          throw new UnprocessableEntityException("PACKAGE_INVALID");
        }
        await this.persist(pkg, true);
      },
    });
  }

  async onModuleDestroy() {
    await this.bus?.close();
  }

  importContract(input: unknown) {
    return this.persist(validatePackage(input), false);
  }

  private async persist(pkg: ContractPackageV1, replay: boolean) {
    const { contract, parties, members } = pkg;
    const now = new Date().toISOString();
    const metadata = { version: 1, createdAt: now, updatedAt: now };
    return this.repository.transact(
      [CONTRACTS, MILESTONES],
      (tables) => {
        const previous = tables[CONTRACTS].find(({ id }) => id === contract.id);
        if (previous) {
          if (
            replay &&
            previous.snapshot &&
            canonical(previous.snapshot) === canonical(pkg)
          )
            return null;
          throw new ConflictException("ALREADY_IMPORTED");
        }
        const stored: ContractRecord = {
          ...metadata,
          id: contract.id,
          code: contract.code,
          title: contract.title,
          type: contract.type,
          valueVnd: contract.valueVnd,
          startDate: contract.start,
          endDate: contract.end,
          origin: "APP",
          lifecycle: "ACTIVE",
          buyerId: parties.buyer.id,
          buyerName: parties.buyer.name,
          supplierId: parties.supplier.id,
          supplierName: parties.supplier.name,
          members: members.map(({ userId, side }) => ({ userId, side })),
          snapshot: pkg,
        };
        const milestones: MilestoneRecord[] = pkg.milestones.map((m) => ({
          ...metadata,
          id: `${contract.id}:${m.sequence}`,
          contractId: contract.id,
          sequence: m.sequence,
          type: m.type,
          name: m.type,
          dueDate: m.due,
          plannedVnd: m.plannedVnd,
          status: "PENDING_EVALUATION",
          pending: [],
        }));
        for (const milestone of milestones)
          initializeImportedConditions(milestone, pkg);
        if (
          milestones.some((m) =>
            tables[MILESTONES].some(({ id }) => id === m.id),
          )
        ) {
          throw new ConflictException("ALREADY_IMPORTED");
        }
        tables[CONTRACTS].push(stored);
        tables[MILESTONES].push(...milestones);
        return { id: contract.id };
      },
      (result) =>
        result
          ? [
              {
                id: randomUUID(),
                ...metadata,
                organizationId: parties.buyer.id,
                action: "IMPORT_SIGNED_CONTRACT",
                resource: CONTRACTS,
                recordId: result.id,
              },
            ]
          : [],
    );
  }
}
