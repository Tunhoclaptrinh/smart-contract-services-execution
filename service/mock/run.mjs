import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startMockApp } from "../dist/mock/mock-app.js";

const apiOnly = process.argv.includes("--api-only");
const frontend = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../btl-frontend",
);
const vite = join(frontend, "node_modules", "vite", "bin", "vite.js");
if (!apiOnly && !existsSync(vite)) {
  throw new Error(
    "btl-frontend dependencies are missing. Run pnpm install there or use --api-only.",
  );
}

const port = Number(process.env.EXECUTION_MOCK_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("INVALID_MOCK_PORT");
const tempRoot = resolve(tmpdir());
const scratch = mkdtempSync(join(tempRoot, "tv4-mock-"));
let web;
process.once("exit", () => {
  web?.kill();
  if (dirname(scratch) === tempRoot)
    rmSync(scratch, { recursive: true, force: true });
});

const app = await startMockApp(scratch, port);
const api = await app.getUrl();
console.log(`TV4 mock API: ${api}/api/v1`);
if (!apiOnly) {
  web = spawn(
    process.execPath,
    [vite, "--host", "127.0.0.1", "--port", "5173", "--strictPort"],
    {
      cwd: frontend,
      env: { ...process.env, VITE_API_PROXY: api },
      stdio: "inherit",
      windowsHide: true,
    },
  );
  web.once("error", async (error) => {
    console.error(error);
    process.exitCode = 1;
    await app.close();
  });
  web.once("exit", async (code) => {
    process.exitCode = code ?? 0;
    await app.close();
  });
}
