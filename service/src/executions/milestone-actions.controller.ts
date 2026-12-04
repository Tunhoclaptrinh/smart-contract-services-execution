import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import {
  createValidationPipe,
  CurrentUser,
  RequirePermission,
  type Actor,
} from "@sc/nest-common";
import type { Request } from "express";
import {
  ApprovalInput,
  DisputeResolution,
  EvidenceBatchInput,
  EvidenceInput,
  ExceptionDecisionInput,
  ExceptionListQuery,
  ExceptionProposalInput,
  RequiredNote,
} from "./milestone-action.dto";
import { MilestoneActionsService } from "./milestone-actions.service";
import { MilestoneEvaluationService } from "./milestone-evaluation";

const validation = createValidationPipe();
const validateExceptionQuery = {
  transform: (query: unknown) =>
    validation.transform(query, {
      type: "query",
      metatype: ExceptionListQuery,
    }),
};
// The explicit metatype also validates bodies when using tsx watch.
const validateBody = (
  metatype:
    | typeof EvidenceInput
    | typeof EvidenceBatchInput
    | typeof ApprovalInput
    | typeof RequiredNote
    | typeof DisputeResolution
    | typeof ExceptionProposalInput
    | typeof ExceptionDecisionInput,
) => ({
  transform: (body: unknown) =>
    validation.transform(body, { type: "body", metatype }),
});

@Controller()
export class MilestoneActionsController {
  constructor(
    @Inject(MilestoneActionsService)
    private readonly actions: MilestoneActionsService,
    @Inject(MilestoneEvaluationService)
    private readonly evaluation: MilestoneEvaluationService,
  ) {}

  @Get("milestones/:id/approval-preview")
  @RequirePermission("approvals:read")
  approvalPreview(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.evaluation.preview(actor, id);
  }

  @Get("milestones/:id/evidence-preview")
  @RequirePermission("evidence:submit")
  async evidencePreview(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Query("eventTypes") types?: string,
  ) {
    if (
      typeof types !== "string" ||
      !/^[A-Z_]{1,40}(,[A-Z_]{1,40}){0,15}$/.test(types)
    )
      throw new BadRequestException("INVALID_EVIDENCE_SCOPE");
    const eventTypes = [...new Set(types.split(","))].filter(
      (type) => type !== "OTHER",
    );
    if (!eventTypes.length)
      throw new BadRequestException("INVALID_EVIDENCE_SCOPE");
    await Promise.all(
      eventTypes.map((type) =>
        this.actions.authorizeEvidenceUpload(actor, id, type),
      ),
    );
    return this.evaluation.preview(actor, id, eventTypes);
  }

  @Get("milestones/:id/evidence")
  @RequirePermission("contracts:read")
  listEvidence(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.actions.listEvidence(actor, id);
  }

  @Get("milestones/:id/history")
  @RequirePermission("contracts:read")
  history(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.actions.history(actor, id);
  }

  @Get("milestones/:id/evidence-upload/:eventType")
  @RequirePermission("evidence:submit")
  evidenceUpload(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Param("eventType") eventType: string,
  ) {
    return this.actions.authorizeEvidenceUpload(actor, id, eventType);
  }

  @Post("milestones/:id/evidence")
  @RequirePermission("evidence:submit")
  submitEvidence(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(EvidenceInput)) input: EvidenceInput,
    @Req() req: Request,
  ) {
    return this.actions.submitEvidence(
      actor,
      id,
      input,
      req.headers.authorization?.replace(/^Bearer\s+/i, ""),
    );
  }

  @Post("milestones/:id/evidence/batch")
  @RequirePermission("evidence:submit")
  submitEvidenceBatch(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(EvidenceBatchInput)) input: EvidenceBatchInput,
    @Req() req: Request,
  ) {
    return this.actions.submitEvidenceBatch(
      actor,
      id,
      input.items,
      req.headers.authorization?.replace(/^Bearer\s+/i, ""),
    );
  }

  @Post("milestones/:id/approvals")
  @RequirePermission("approvals:vote")
  approve(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(ApprovalInput)) input: ApprovalInput,
  ) {
    return this.actions.approve(actor, id, input);
  }

  @Post("milestones/:id/approval-info-requests")
  @RequirePermission("approvals:vote")
  requestApprovalInfo(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(RequiredNote)) input: RequiredNote,
  ) {
    return this.actions.requestApprovalInfo(actor, id, input.note);
  }

  @Post("milestones/:id/rejections")
  @RequirePermission("approvals:vote")
  reject(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(RequiredNote)) input: RequiredNote,
  ) {
    return this.actions.reject(actor, id, input.note);
  }

  @Get("milestones/:id/disputes")
  @RequirePermission("disputes:read")
  listDisputes(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.actions.listDisputes(actor, id);
  }

  @Post("milestones/:id/disputes")
  @RequirePermission("disputes:open")
  openDispute(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(RequiredNote)) input: RequiredNote,
  ) {
    return this.actions.openDispute(actor, id, input.note);
  }

  @Get("exceptions")
  @RequirePermission("exceptions:read")
  listExceptionQueue(
    @CurrentUser() actor: Actor,
    @Query(validateExceptionQuery) query: ExceptionListQuery,
  ) {
    return this.actions.listExceptionQueue(actor, query);
  }

  @Get("milestones/:id/exceptions")
  @RequirePermission("exceptions:read")
  listExceptions(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.actions.listExceptions(actor, id);
  }

  @Post("milestones/:id/exceptions")
  @RequirePermission("exceptions:propose")
  proposeException(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(ExceptionProposalInput)) input: ExceptionProposalInput,
  ) {
    return this.actions.proposeException(actor, id, input);
  }

  @Post("exceptions/:id/decision")
  @HttpCode(200)
  @RequirePermission("exceptions:decide")
  decideException(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(ExceptionDecisionInput)) input: ExceptionDecisionInput,
  ) {
    return this.actions.decideException(actor, id, input);
  }

  @Post("disputes/:id/resolution")
  @HttpCode(200)
  @RequirePermission("disputes:resolve")
  resolveDispute(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(DisputeResolution)) input: DisputeResolution,
  ) {
    return this.actions.resolveDispute(actor, id, input);
  }
}
