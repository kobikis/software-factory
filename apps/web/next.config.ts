import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: [
    "@software-factory/assistant",
    "@software-factory/foreman",
    "@software-factory/slack",
    "@software-factory/agent-runner-sandcastle",
    "@software-factory/repo-git",
    "@software-factory/brain-git",
    "@software-factory/secret-store-keychain",
    "@software-factory/brain-mcp",
    "@software-factory/tracker-github",
  ],
  // Bolt (and the Socket Mode client under it) and Sandcastle run as plain Node, unbundled.
  serverExternalPackages: ["@slack/bolt", "@ai-hero/sandcastle"],
};

export default config;
