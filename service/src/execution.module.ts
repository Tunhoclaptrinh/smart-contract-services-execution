import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import {
  BaseController,
  BaseService,
  createBus,
  HealthController,
  JwtAuthGuard,
  PermissionsController,
  Repository,
  RolesGuard,
  type ServiceOptions,
} from "@sc/nest-common";
import { seedDemoContracts } from "./executions/demo";
import { seedDemoExceptions } from "./executions/demo-exceptions";
import { ContractImportsService } from "./executions/contract-imports.service";
import { ExecutionsController } from "./executions/executions.controller";
import { ExecutionsService } from "./executions/executions.service";
import { MilestoneActionsController } from "./executions/milestone-actions.controller";
import { MilestoneActionsService } from "./executions/milestone-actions.service";

@Module({
  controllers: [
    HealthController,
    BaseController,
    PermissionsController,
    ExecutionsController,
  ],
  providers: [
    Repository,
    BaseService,
    ExecutionsService,
    ContractImportsService,
    // Authentication sets req.user before the permissions guard runs.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [Repository, ExecutionsService],
})
export class ExecutionModule {}

@Module({
  imports: [ExecutionModule],
  controllers: [MilestoneActionsController],
  providers: [MilestoneActionsService],
})
class ExecutionApplicationModule {}

export const executionOptions: ServiceOptions = {
  module: ExecutionApplicationModule,
  name: "execution",
  port: 3005,
  async beforeListen(app) {
    if (process.env.EXECUTION_DEMO_DATA === "true") {
      await seedDemoContracts(app.get(Repository));
    }
    if (process.env.EXECUTION_EXCEPTION_DEMO === "true") {
      await seedDemoExceptions(app.get(Repository));
    }
    if (process.env.BUS_URL) {
      await app.get(ContractImportsService).subscribe(createBus());
    }
  },
};
