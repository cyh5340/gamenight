// One-time (idempotent) Luxor setup for the build agent:
//  - saves OPENAI_API_KEY from .env as a Luxor workspace secret
//  - creates the request policy (LUXOR_SECRET_POLICY, default "openai") that lets sandboxes
//    send secrets://OPENAI_API_KEY to api.openai.com; Luxor swaps in the real key outside the VM
//   pnpm setup:secrets

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { LuxorSandbox, WorkspaceClient, type SecretRequestRule } from "@luxorai/sandbox";

const envFile = resolve(import.meta.dirname, "../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const SECRET = "OPENAI_API_KEY";
const key = process.env[SECRET];
if (!key) throw new Error(`${SECRET} is empty in .env`);
const policyName = process.env.LUXOR_SECRET_POLICY || "openai";

const me = await new LuxorSandbox().whoAmI();
const ws = new WorkspaceClient({ workspaceId: me.ownerId });
try {
  const { secrets } = await ws.secrets.list();
  const existing = secrets.find((s) => s.name === SECRET);
  const value = new TextEncoder().encode(key);
  if (existing) {
    await ws.secrets.update(existing.id, { expectedRevision: existing.revision, value });
    console.log(`updated secret ${SECRET}`);
  } else {
    await ws.secrets.create(SECRET, value, { description: "Game Night build agent (Codex CLI)" });
    console.log(`created secret ${SECRET}`);
  }

  // OpenAI takes the key as "Authorization: Bearer <key>"; the client supplies "Bearer ".
  const rules: SecretRequestRule[] = ["Authorization"].map((header) => ({
    origin: "https://api.openai.com",
    methods: ["GET", "POST"],
    pathPrefix: "/",
    header,
    secrets: [SECRET],
  }));
  let policy;
  try {
    policy = await ws.secrets.policies.get(policyName);
  } catch {
    policy = undefined;
  }
  if (policy) {
    await ws.secrets.policies.update(policy.id, rules, { expectedRevision: policy.revision });
    console.log(`updated policy ${policyName}`);
  } else {
    await ws.secrets.policies.create(policyName, rules);
    console.log(`created policy ${policyName}`);
  }
} finally {
  await ws.close();
}
