import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  createValidationPipe,
  CurrentUser,
  RequirePermission,
  type Actor,
  type ListQuery,
} from "@sc/nest-common";
import { Type } from "class-transformer";
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ExecutionsService } from "./executions.service";
import { ContractImportsService } from "./contract-imports.service";

class PageQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

class ExecutionListQuery extends PageQuery {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}

const validation = createValidationPipe();
const validateListQuery = {
  // tsx watch does not emit the parameter types the global pipe uses.
  transform: (query: unknown) =>
    validation.transform(query, {
      type: "query",
      metatype: ExecutionListQuery,
    }),
};
const validatePageQuery = {
  transform: (query: unknown) =>
    validation.transform(query, { type: "query", metatype: PageQuery }),
};

@Controller()
export class ExecutionsController {
  constructor(
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
    @Inject(ContractImportsService)
    private readonly imports: ContractImportsService,
  ) {}

  @Get("executions")
  @RequirePermission("contracts:read")
  list(
    @CurrentUser() actor: Actor,
    @Query(validateListQuery) query: ListQuery,
  ) {
    return this.executions.list(actor, query);
  }

  @Get("executions/:contractId")
  @RequirePermission("contracts:read")
  get(@CurrentUser() actor: Actor, @Param("contractId") contractId: string) {
    return this.executions.get(actor, contractId);
  }

  @Get("executions/:contractId/members")
  @RequirePermission("contracts:read")
  getMembers(
    @CurrentUser() actor: Actor,
    @Param("contractId") contractId: string,
  ) {
    return this.executions.getMembers(actor, contractId);
  }

  @Get("milestones/:id")
  @RequirePermission("contracts:read")
  getMilestone(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.executions.getMilestone(actor, id);
  }

  @Get("milestones/:id/payment-eligibility")
  @RequirePermission("payments:transfer")
  getPaymentEligibility(@CurrentUser() actor: Actor, @Param("id") id: string) {
    return this.executions.getPaymentEligibility(actor, id);
  }

  @Get("tasks")
  @RequirePermission("tasks:read")
  listTasks(
    @CurrentUser() actor: Actor,
    @Query(validatePageQuery) query: ListQuery,
  ) {
    return this.executions.listTasks(actor, query);
  }

  @Post("contract-imports")
  @RequirePermission("contract-imports:create")
  importContract(@Body() body: unknown) {
    return this.imports.importContract(body);
  }
}
