import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@chat-adapter/state-memory",
    "chat",
  ],
};

export default nextConfig;
