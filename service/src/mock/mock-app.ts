import { Module, type INestApplication } from "@nestjs/common";
import { bootstrapService, Repository } from "@sc/nest-common";
import { ExecutionModule } from "../execution.module";
import { seedDemoContracts } from "../executions/demo";
import { MockAuthController } from "./mock-auth.controller";
import {
  MockWorkflowController,
  seedMockActions,
} from "./mock-workflow.controller";

@Module({
  imports: [ExecutionModule],
  controllers: [MockAuthController, MockWorkflowController],
})
class MockModule {}

export async function startMockApp(
  dataDir: string,
  port: number,
): Promise<INestApplication> {
  if (process.env.NODE_ENV === "production")
    throw new Error("MOCK_REQUIRES_LOCAL_DEVELOPMENT");
  Object.assign(process.env, {
    STORAGE_DRIVER: "file",
    DATA_DIR: dataDir,
    JWT_KEY_DIR: dataDir,
    JWT_PRIVATE_KEY: "",
    JWT_PUBLIC_KEY: "",
    JWKS_URL: "",
    BUS_URL: "",
    DATABASE_URL: "",
    API_HOST: "127.0.0.1",
    PORT: String(port),
    SERVICE_NAME: "execution-mock",
    WEB_ORIGIN: "http://127.0.0.1:5173,http://localhost:5173",
  });
  return bootstrapService({
    module: MockModule,
    name: "execution-mock",
    async beforeListen(app) {
      const repository = app.get(Repository);
      await seedDemoContracts(repository);
      await seedMockActions(repository);
    },
  });
}
