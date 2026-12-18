import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: [
    "@software-factory/assistant",
    "@software-factory/foreman",
    "@software-factory/slack",
    "@software-factory/telegram",
    "@software-factory/agent-runner-sandcastle",
    "@software-factory/repo-git",
    "@software-factory/brain-git",
    "@software-factory/secret-store-keychain",
    "@software-factory/brain-mcp",
    "@software-factory/tracker-github",
    "@software-factory/tracker-file",
    "@software-factory/supervisor-agent-sdk",
  ],
  // Bolt (and the Socket Mode client under it), Sandcastle and the Agent SDK (the Supervisor's) run as plain Node, unbundled.
  // A note's Attachment, or a chat message's (25 MB together, ~33.4 MB as base64 JSON); the login proxy cuts at 10 MB by default.
  experimental: { proxyClientMaxBodySize: "40mb" },
  serverExternalPackages: ["@slack/bolt", "@ai-hero/sandcastle", "@anthropic-ai/claude-agent-sdk"],
};

export default config;
