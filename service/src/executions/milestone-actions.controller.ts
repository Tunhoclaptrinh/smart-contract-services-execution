import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
} from "@nestjs/common";
import {
  createValidationPipe,
  CurrentUser,
  RequirePermission,
  type Actor,
} from "@sc/nest-common";
import {
  ApprovalInput,
  DisputeResolution,
  EvidenceInput,
  ExceptionDecisionInput,
  ExceptionProposalInput,
  RequiredNote,
} from "./milestone-action.dto";
import { MilestoneActionsService } from "./milestone-actions.service";

const validation = createValidationPipe();
// The explicit metatype also validates bodies when using tsx watch.
const validateBody = (
  metatype:
    | typeof EvidenceInput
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
  ) {}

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

  @Post("milestones/:id/evidence")
  @RequirePermission("evidence:submit")
  submitEvidence(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(EvidenceInput)) input: EvidenceInput,
  ) {
    return this.actions.submitEvidence(actor, id, input);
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
