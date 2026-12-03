import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Repository } from "@sc/nest-common";
import seedModule from "../dist/executions/seed-datapack.js";

const [
  input,
  codeCash = fileURLToPath(new URL("../../../codecash", import.meta.url)),
] = process.argv.slice(2);
if (!input || process.env.NODE_ENV === "production") {
  throw new Error(
    "Local use: pnpm seed:datapack <Data Pack folder> [CodeCash checkout]",
  );
}

const payload = JSON.parse(
  execFileSync(
    process.env.PYTHON ?? "python",
    [
      "-B",
      fileURLToPath(new URL("./read-datapack.py", import.meta.url)),
      resolve(codeCash, "apps", "engine"),
      resolve(input),
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  ),
);

const repository = new Repository();
if (!["file", "postgres"].includes(repository.driver))
  throw new Error("Data Pack seed requires file or PostgreSQL storage");
try {
  await repository.init();
  const counts = await seedModule.seedDataPack(repository, payload);
  console.log(JSON.stringify(counts));
} finally {
  await repository.onModuleDestroy();
}
