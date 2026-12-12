// One-time (idempotent) Luxor setup for the build agent:
//  - saves ANTHROPIC_API_KEY from .env as a Luxor workspace secret
//  - creates the request policy (LUXOR_SECRET_POLICY, default "anthropic") that lets sandboxes
//    send secrets://ANTHROPIC_API_KEY to api.anthropic.com; Luxor swaps in the real key outside the VM
//   pnpm setup:secrets

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { LuxorSandbox, WorkspaceClient, type SecretRequestRule } from "@luxorai/sandbox";

const envFile = resolve(import.meta.dirname, "../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const key = process.env.ANTHROPIC_API_KEY;
if (!key) throw new Error("ANTHROPIC_API_KEY is empty in .env");
const policyName = process.env.LUXOR_SECRET_POLICY || "anthropic";
const SECRET = "ANTHROPIC_API_KEY";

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
    await ws.secrets.create(SECRET, value, { description: "Game Night build agent (Claude Code)" });
    console.log(`created secret ${SECRET}`);
  }

  // Claude Code sends the key as x-api-key; allow Authorization too in case it uses a bearer header.
  const rules: SecretRequestRule[] = ["x-api-key", "Authorization"].map((header) => ({
    origin: "https://api.anthropic.com",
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
