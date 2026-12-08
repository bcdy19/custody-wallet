import type { NextConfig } from "next";

const api = process.env.API_URL ?? "http://127.0.0.1:3100";
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8547";

const nextConfig: NextConfig = {
  // A second console (make web-sepolia) builds into its own directory.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  cacheComponents: true,
  partialPrefetching: true,
  allowedDevOrigins: ["127.0.0.1"],
  // No AGENTS.md: next dev would otherwise write instructions for coding agents into the repo.
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The browser talks only to this server: /api/* goes to the NestJS API, /rpc to the chain node.
  rewrites() {
    return [
      { source: "/api/:path*", destination: `${api}/:path*` },
      { source: "/rpc", destination: rpc },
    ];
  },
};

export default nextConfig;
