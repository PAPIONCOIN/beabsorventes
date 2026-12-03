import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { exitStatusFromChild, projectRoot } from "./with-app-env.mjs";

const root = projectRoot();
const testEnvironment = { ...process.env };
const tests = [
  "scripts/**/*.test.mjs",
  "src/lib/app-data/app-data.test.ts",
  "src/lib/app-data/readiness-schedule.test.ts",
  "src/lib/auth/gate-identity.test.ts",
  "src/lib/auth/sign-in-gate.test.ts",
  "src/lib/shop.integration.test.ts",
];

async function runTests(env) {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--test", ...tests], {
    cwd: root,
    env,
    stdio: "inherit",
  });
  const [code, signal] = await once(child, "exit");
  return exitStatusFromChild(code, signal);
}

if (testEnvironment.SHOP_URL) {
  process.exitCode = await runTests(testEnvironment);
} else {
  const password = randomBytes(24).toString("base64url");
  Object.assign(process.env, {
    NODE_ENV: "development",
    VITE_AUTH_ENABLED: "false",
    ADMIN_EMAIL: "review-admin@example.test",
    ADMIN_PASSWORD: password,
    SESSION_SECRET: randomBytes(32).toString("hex"),
    DATABASE_URL: "",
    MELHOR_ENVIO_TOKEN: "",
    CORREIOS_API_CODE: "",
    MERCADOPAGO_ACCESS_TOKEN: "",
    RESEND_API_KEY: "",
  });

  const { createServer } = await import("vite");
  const shop = await createServer({
    root,
    envDir: false,
    server: { host: "127.0.0.1", port: 0, strictPort: true },
  });
  try {
    await shop.listen(0);
    const address = shop.httpServer?.address();
    if (!address || typeof address === "string") {
      throw new Error("A loja de teste não abriu uma porta TCP.");
    }
    process.exitCode = await runTests({
      ...testEnvironment,
      SHOP_URL: `http://127.0.0.1:${address.port}`,
      SHOP_TEST_ADMIN_PASSWORD: password,
    });
  } finally {
    await shop.close();
  }
}
