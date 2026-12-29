// Entry point of the Render backend image: apply migrations, then run the API and the worker side by
// side. If either process exits, stop the other and exit with its code so Render restarts the
// container. SIGTERM from Render is forwarded so both shut down gracefully.
import { spawn, spawnSync } from "node:child_process";

const env = { ...process.env };
// Render tells the service which port to listen on through PORT.
env.API_PORT ??= env.PORT ?? "4000";

const migrate = spawnSync(
  "npx",
  ["prisma", "migrate", "deploy", "--schema", "packages/db/prisma/schema.prisma"],
  { cwd: "/app", env, stdio: "inherit" },
);
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

const children = ["api", "worker"].map((name) =>
  spawn("node", ["dist/index.js"], { cwd: `/app/apps/${name}`, env, stdio: "inherit" }),
);

let exiting = false;
function stopAll(signal) {
  for (const child of children) if (child.exitCode === null) child.kill(signal);
}
for (const child of children) {
  child.on("exit", (code, signal) => {
    if (exiting) return;
    exiting = true;
    stopAll("SIGTERM");
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    exiting = true;
    stopAll(signal);
  });
}
