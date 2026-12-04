import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  CurrentUser,
  Repository,
  RequirePermission,
  type Actor,
  type RecordEntity,
} from "@sc/nest-common";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from "class-validator";
import { randomUUID } from "node:crypto";
import { CONTRACTS, type ContractRecord } from "../executions/contracts";
import { canSee } from "../executions/executions.service";
import {
  ApprovalInput,
  EvidenceBatchInput,
  EvidenceInput,
  RequiredNote,
} from "../executions/milestone-action.dto";
import {
  MILESTONES,
  type MilestoneRecord,
  type PendingItem,
} from "../executions/milestones";
import { validateMockBody } from "./validate";

class NoteInput {
  @IsString() @IsNotEmpty() note!: string;
}
class ResolutionInput extends NoteInput {
  @IsIn(["RESOLVE", "REQUEST_INFO"]) option!: "RESOLVE" | "REQUEST_INFO";
}
class ExceptionInput {
  @IsString() @IsNotEmpty() eventId!: string;
  @IsString() @IsNotEmpty() reason!: string;
}
class ExceptionDecisionInput {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() note?: string;
}

const MOCK_ACTIONS = "mock-actions";
type ActionKind =
  | "EVIDENCE"
  | "APPROVAL"
  | "APPROVAL_INFO_REQUESTED"
  | "REJECTION"
  | "DISPUTE"
  | "EXCEPTION";
interface MockAction extends RecordEntity {
  kind: ActionKind;
  milestoneId: string;
  actorId: string;
  status: "OPEN" | "RECORDED" | "VOID" | "CLOSED";
  value?: object;
  sha256?: string;
  eventId?: string;
  conditionKey?: string;
}

function record(
  kind: ActionKind,
  milestoneId: string,
  actorId: string,
  fields: Partial<MockAction> = {},
): MockAction {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    createdAt: now,
    updatedAt: now,
    version: 1,
    kind,
    milestoneId,
    actorId,
    status: "RECORDED",
    ...fields,
  };
}

export async function seedMockActions(repo: Repository) {
  await repo.mutate(MOCK_ACTIONS, (rows) => {
    rows.push(
      record("EVIDENCE", "MS0413", "u-outside", {
        id: "MOCK-INVALID-EVIDENCE",
        value: { eventType: "ACCEPTANCE" },
      }),
    );
  });
}

const buyerEvidence = new Set([
  "CONTRACT_SIGNED",
  "KICKOFF_CONFIRMED",
  "REQUIREMENTS_APPROVED",
  "UAT_PASSED",
  "ACCEPTANCE",
]);

function initializeImportedConditions(
  contract: ContractRecord,
  m: MilestoneRecord,
) {
  if (m.pending.length || m.status !== "PENDING_EVALUATION") return;
  const stage = contract.snapshot?.milestones.find(
    (item) => item.sequence === m.sequence,
  );
  if (!stage) return;
  m.pending = [
    ...stage.requiredEvents.map((subject): PendingItem => ({
      key: `EVENT:${subject}`,
      subject,
      kind: "EVIDENCE",
      side: buyerEvidence.has(subject) ? "BUYER" : "SUPPLIER",
      state: subject === "CONTRACT_SIGNED" ? "DONE" : "BLOCKING",
    })),
    ...stage.approvalRoles.map((subject): PendingItem => ({
      key: `APPROVAL:${subject}`,
      subject,
      kind: "APPROVAL",
      side: "BUYER",
      state: "WAITING",
    })),
  ];
}

/** Scenario transitions only. Real payment amounts and evaluation rules belong to decision. */
function updateMockStatus(m: MilestoneRecord) {
  const needsEvidence = m.pending.some(
    (item) => item.kind === "EVIDENCE" && item.state !== "DONE",
  );
  const needsApproval = m.pending.some(
    (item) => item.kind === "APPROVAL" && item.state !== "DONE",
  );
  const disputed = m.pending.some(
    (item) => item.kind === "DISPUTE" && item.state === "BLOCKING",
  );
  for (const item of m.pending) {
    if (item.kind === "APPROVAL" && item.state !== "DONE") {
      item.state = needsEvidence ? "WAITING" : "BLOCKING";
    }
  }
  if (disputed) m.status = "ON_HOLD";
  else if (needsEvidence) m.status = "WAITING_EVIDENCE";
  else if (needsApproval) m.status = "WAITING_APPROVAL";
  else m.status = "ELIGIBLE_FOR_PAYMENT";
  m.pending = m.pending.filter((item) => item.kind !== "PAYMENT");
  if (m.status === "ELIGIBLE_FOR_PAYMENT") {
    m.pending.push({
      key: "PAYMENT",
      kind: "PAYMENT",
      state: "BLOCKING",
      side: "BUYER",
      subject: null,
    });
  }
}

type Target = { id: string; kind?: "DISPUTE" | "EXCEPTION" };
type Change = (
  m: MilestoneRecord,
  c: ContractRecord,
  rows: MockAction[],
  target?: MockAction,
) => MockAction | MockAction[];

@Controller()
export class MockWorkflowController {
  constructor(@Inject(Repository) private readonly repository: Repository) {}

  @Post("milestones/:id/evidence")
  @RequirePermission("evidence:submit")
  submitEvidence(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(EvidenceInput, body);
    return this.change(actor, { id }, (m, c, rows) =>
      this.recordEvidence(actor, input, m, c, rows),
    );
  }

  @Post("milestones/:id/evidence/batch")
  @RequirePermission("evidence:submit")
  submitEvidenceBatch(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const { items } = validateMockBody(EvidenceBatchInput, body);
    return this.change(actor, { id }, (m, c, rows) =>
      items.map((input) => this.recordEvidence(actor, input, m, c, rows)),
    );
  }

  private recordEvidence(
    actor: Actor,
    input: EvidenceInput,
    m: MilestoneRecord,
    c: ContractRecord,
    rows: MockAction[],
  ) {
    const item = m.pending.find(
      (condition) =>
        condition.kind === "EVIDENCE" && condition.subject === input.eventType,
    );
    const allowedSide =
      actor.role === "SUPPLIER" && actor.organizationId === c.supplierId
        ? "SUPPLIER"
        : "BUYER";
    if (!item || item.side !== allowedSide)
      throw new ForbiddenException("NOT_AUTHORIZED_PARTY");
    if (
      item.state === "DONE" ||
      rows.some(
        (row) =>
          row.milestoneId === m.id &&
          row.kind === "EVIDENCE" &&
          row.status !== "VOID" &&
          row.sha256 === input.sha256,
      )
    ) {
      throw new ConflictException("DUPLICATE_EVIDENCE");
    }
    if (input.eventType === "INVOICE") {
      const invoice = input.invoice;
      if (
        !invoice ||
        BigInt(invoice.netVnd) + BigInt(invoice.vatVnd) !==
          BigInt(invoice.amountVnd)
      ) {
        throw new UnprocessableEntityException("INVOICE_INVALID");
      }
      if (BigInt(invoice.amountVnd) !== BigInt(m.plannedVnd))
        throw new UnprocessableEntityException("INVOICE_AMOUNT_MISMATCH");
    }
    item.state = "DONE";
    updateMockStatus(m);
    return this.add(
      rows,
      record("EVIDENCE", m.id, actor.id, {
        value: input,
        sha256: input.sha256,
        conditionKey: item.key,
      }),
    );
  }

  @Post("milestones/:id/approvals")
  @RequirePermission("approvals:vote")
  approve(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(ApprovalInput, body ?? {});
    return this.change(actor, { id }, (m, c, rows) => {
      const item = m.pending.find(
        (condition) =>
          condition.kind === "APPROVAL" && condition.subject === actor.role,
      );
      if (!item || actor.organizationId !== c.buyerId)
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      if (item.state === "DONE")
        throw new ConflictException("ALREADY_APPROVED_BY_ROLE");
      if (item.state !== "BLOCKING" || m.status === "ON_HOLD")
        throw new ConflictException("MILESTONE_NOT_READY");
      item.state = "DONE";
      updateMockStatus(m);
      return this.add(rows, record("APPROVAL", id, actor.id, { value: input }));
    });
  }

  @Post("milestones/:id/approval-info-requests")
  @RequirePermission("approvals:vote")
  requestApprovalInfo(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(RequiredNote, body);
    return this.change(actor, { id }, (_m, contract, rows) => {
      if (actor.organizationId !== contract.buyerId)
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      return this.add(
        rows,
        record("APPROVAL_INFO_REQUESTED", id, actor.id, { value: input }),
      );
    });
  }

  @Post("milestones/:id/rejections")
  @RequirePermission("approvals:vote")
  reject(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(NoteInput, body);
    return this.change(actor, { id }, (m, c, rows) => {
      if (actor.organizationId !== c.buyerId)
        throw new ForbiddenException("ROLE_NOT_REQUIRED");
      m.status = "REJECTED";
      return this.add(
        rows,
        record("REJECTION", id, actor.id, { value: input }),
      );
    });
  }

  @Post("milestones/:id/disputes")
  @RequirePermission("disputes:open")
  openDispute(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(NoteInput, body);
    return this.change(actor, { id }, (m, _c, rows) => {
      if (
        rows.some(
          (row) =>
            row.kind === "DISPUTE" &&
            row.milestoneId === id &&
            row.status === "OPEN",
        )
      ) {
        throw new ConflictException("DISPUTE_ALREADY_OPEN");
      }
      const action = this.add(
        rows,
        record("DISPUTE", id, actor.id, { status: "OPEN", value: input }),
      );
      m.pending.unshift({
        key: `DISPUTE:${action.id}`,
        kind: "DISPUTE",
        state: "BLOCKING",
        side: "BUYER",
        subject: null,
      });
      updateMockStatus(m);
      return action;
    });
  }

  @Post("disputes/:id/resolution")
  @RequirePermission("disputes:resolve")
  @HttpCode(200)
  resolveDispute(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(ResolutionInput, body);
    return this.change(
      actor,
      { id, kind: "DISPUTE" },
      (m, c, _rows, target) => {
        if (actor.organizationId !== c.buyerId)
          throw new ForbiddenException("CANNOT_RESOLVE_DISPUTE");
        const dispute = target!;
        if (dispute.status !== "OPEN")
          throw new ConflictException("DISPUTE_NOT_OPEN");
        dispute.value = { ...dispute.value, resolution: input };
        if (input.option === "RESOLVE") {
          dispute.status = "CLOSED";
          m.pending = m.pending.filter((item) => item.key !== `DISPUTE:${id}`);
          updateMockStatus(m);
        }
        return dispute;
      },
    );
  }

  @Post("milestones/:id/exceptions")
  @RequirePermission("exceptions:propose")
  proposeException(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(ExceptionInput, body);
    return this.change(actor, { id }, (_m, c, rows) => {
      if (actor.organizationId !== c.buyerId)
        throw new ForbiddenException("CONTRACT_OWNER_ONLY");
      const event = rows.find(
        (row) =>
          row.id === input.eventId &&
          row.kind === "EVIDENCE" &&
          row.milestoneId === id &&
          row.status === "RECORDED",
      );
      if (!event || event.id !== "MOCK-INVALID-EVIDENCE")
        throw new BadRequestException("EVENT_NOT_VOIDABLE");
      if (
        rows.some(
          (row) =>
            row.kind === "EXCEPTION" &&
            row.eventId === event.id &&
            row.status === "OPEN",
        )
      ) {
        throw new ConflictException("EXCEPTION_ALREADY_OPEN");
      }
      return this.add(
        rows,
        record("EXCEPTION", id, actor.id, {
          status: "OPEN",
          eventId: event.id,
          value: input,
        }),
      );
    });
  }

  @Post("exceptions/:id/decision")
  @RequirePermission("exceptions:decide")
  @HttpCode(200)
  decideException(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const input = validateMockBody(ExceptionDecisionInput, body);
    return this.change(
      actor,
      { id, kind: "EXCEPTION" },
      (_m, c, rows, target) => {
        const exception = target!;
        if (actor.organizationId !== c.buyerId)
          throw new ForbiddenException("BUYER_ONLY");
        if (exception.actorId === actor.id)
          throw new ConflictException("SELF_APPROVAL_FORBIDDEN");
        if (exception.status !== "OPEN")
          throw new ConflictException("EXCEPTION_ALREADY_DECIDED");
        exception.status = "CLOSED";
        exception.value = { ...exception.value, decision: input };
        if (input.approve) {
          const event = rows.find((row) => row.id === exception.eventId);
          if (event) event.status = "VOID";
        }
        return exception;
      },
    );
  }

  private add(rows: MockAction[], action: MockAction) {
    rows.push(action);
    return action;
  }

  private change(actor: Actor, input: Target, apply: Change) {
    return this.repository.transact(
      [CONTRACTS, MILESTONES, MOCK_ACTIONS],
      (tables) => {
        const rows = tables[MOCK_ACTIONS] as MockAction[];
        const target = input.kind
          ? rows.find(
              (item) => item.kind === input.kind && item.id === input.id,
            )
          : undefined;
        if (input.kind && !target)
          throw new NotFoundException(`${input.kind}_NOT_FOUND`);
        const id = target?.milestoneId ?? input.id;
        const m = (tables[MILESTONES] as MilestoneRecord[]).find(
          (item) => item.id === id,
        );
        if (!m) throw new NotFoundException("MILESTONE_NOT_FOUND");
        const c = (tables[CONTRACTS] as ContractRecord[]).find(
          (item) => item.id === m.contractId,
        );
        if (!c || !canSee(c, actor))
          throw new ForbiddenException("CONTRACT_ACCESS_DENIED");
        if (
          c.lifecycle !== "ACTIVE" ||
          ["COMPLETED", "REJECTED", "PAYMENT_REQUESTED"].includes(m.status)
        ) {
          throw new ConflictException("MILESTONE_LOCKED");
        }
        initializeImportedConditions(c, m);
        const action = apply(m, c, rows, target);
        m.updatedAt = new Date().toISOString();
        m.version++;
        if (Array.isArray(action))
          return { ids: action.map(({ id }) => id), milestoneId: m.id };
        return {
          id: action.id,
          milestoneId: m.id,
          status: m.status,
          mock: true,
        };
      },
    );
  }
}
