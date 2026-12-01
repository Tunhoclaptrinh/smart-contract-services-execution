import { Body, Controller, Inject, Param, Post } from "@nestjs/common";
import {
  createValidationPipe,
  CurrentUser,
  RequirePermission,
  type Actor,
} from "@sc/nest-common";
import { ApprovalInput, EvidenceInput } from "./milestone-action.dto";
import { MilestoneActionsService } from "./milestone-actions.service";

const validation = createValidationPipe();
// The explicit metatype also validates bodies when using tsx watch.
const validateBody = (
  metatype: typeof EvidenceInput | typeof ApprovalInput,
) => ({
  transform: (body: unknown) =>
    validation.transform(body, { type: "body", metatype }),
});

@Controller("milestones")
export class MilestoneActionsController {
  constructor(
    @Inject(MilestoneActionsService)
    private readonly actions: MilestoneActionsService,
  ) {}

  @Post(":id/evidence")
  @RequirePermission("evidence:submit")
  submitEvidence(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(EvidenceInput)) input: EvidenceInput,
  ) {
    return this.actions.submitEvidence(actor, id, input);
  }

  @Post(":id/approvals")
  @RequirePermission("approvals:vote")
  approve(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(validateBody(ApprovalInput)) input: ApprovalInput,
  ) {
    return this.actions.approve(actor, id, input);
  }
}
