import { Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import {
  CurrentUser,
  RequirePermission,
  createValidationPipe,
  type Actor,
} from "@sc/nest-common";
import { AcceptanceService } from "./acceptance";
import { ContractLifecycleService } from "./contract-lifecycle";
import { AmendmentInput, LifecycleNote, LifecycleVote } from "./lifecycle.dto";

const validation = createValidationPipe();
const body = (
  metatype: typeof AmendmentInput | typeof LifecycleNote | typeof LifecycleVote,
) => ({
  transform: (value: unknown) =>
    validation.transform(value, { type: "body", metatype }),
});

@Controller()
export class LifecycleController {
  constructor(
    @Inject(ContractLifecycleService)
    private readonly lifecycle: ContractLifecycleService,
    @Inject(AcceptanceService) private readonly acceptance: AcceptanceService,
  ) {}

  @Get("milestones/:id/acceptance-requests")
  @RequirePermission("contracts:read")
  acceptanceList(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.acceptance.list(actor, id);
  }

  @Post("milestones/:id/acceptance-requests")
  @RequirePermission("evidence:submit")
  requestAcceptance(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(body(LifecycleNote)) input: LifecycleNote,
  ) {
    return this.acceptance.change(actor, id, "request", input.note);
  }

  @Post("milestones/:id/acceptance-requests/decline")
  @RequirePermission("evidence:submit")
  declineAcceptance(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(body(LifecycleNote)) input: LifecycleNote,
  ) {
    return this.acceptance.change(actor, id, "decline", input.note);
  }

  @Get("executions/:id/lifecycle")
  @RequirePermission("contracts:read")
  getLifecycle(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.lifecycle.get(actor, id);
  }

  @Post("executions/:id/amendments")
  @RequirePermission("contracts:amend")
  proposeAmendment(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(body(AmendmentInput)) input: AmendmentInput,
  ) {
    return this.lifecycle.proposeAmendment(actor, id, input);
  }

  @Post("executions/:id/amendments/:ref/decision")
  @RequirePermission("contracts:amend")
  decideAmendment(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Param("ref") ref: string,
    @Body(body(LifecycleVote)) input: LifecycleVote,
  ) {
    return this.lifecycle.decideAmendment(actor, id, ref, input);
  }

  @Post("executions/:id/amendments/:ref/withdrawal")
  @RequirePermission("contracts:amend")
  withdrawAmendment(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Param("ref") ref: string,
  ) {
    return this.lifecycle.decideAmendment(actor, id, ref);
  }

  @Post("executions/:id/liquidations")
  @RequirePermission("contracts:liquidate")
  proposeLiquidation(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Body(body(LifecycleNote)) input: LifecycleNote,
  ) {
    return this.lifecycle.proposeLiquidation(actor, id, input.note);
  }

  @Post("executions/:id/liquidations/:ref/decision")
  @RequirePermission("contracts:liquidate")
  decideLiquidation(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Param("ref") ref: string,
    @Body(body(LifecycleVote)) input: LifecycleVote,
  ) {
    return this.lifecycle.decideLiquidation(actor, id, ref, input);
  }

  @Post("executions/:id/liquidations/:ref/withdrawal")
  @RequirePermission("contracts:liquidate")
  withdrawLiquidation(
    @CurrentUser() actor: Actor,
    @Param("id") id: string,
    @Param("ref") ref: string,
  ) {
    return this.lifecycle.decideLiquidation(actor, id, ref);
  }
}
