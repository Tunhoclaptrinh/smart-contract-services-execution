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
import { ContractImportsService } from "./executions/contract-imports.service";
import { ExecutionsController } from "./executions/executions.controller";
import { ExecutionsService } from "./executions/executions.service";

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
  exports: [Repository],
})
export class ExecutionModule {}

export const executionOptions: ServiceOptions = {
  module: ExecutionModule,
  name: "execution",
  port: 3005,
  async beforeListen(app) {
    if (process.env.EXECUTION_DEMO_DATA === "true") {
      await seedDemoContracts(app.get(Repository));
    }
    if (process.env.BUS_URL) {
      await app.get(ContractImportsService).subscribe(createBus());
    }
  },
};
