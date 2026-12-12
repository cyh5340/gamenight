import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@chat-adapter/state-memory", "chat", "@gamenight/shared"],
  serverExternalPackages: ["@luxorai/sandbox"],
  // Dev server is reachable from phones on the LAN.
  allowedDevOrigins: ["*.local", "192.168.*.*", "10.*.*.*", "172.*.*.*"],
  // Don't rewrite the scaffold's AGENTS.md on every `next dev`.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
