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
  // A note's Attachment may be 25 MB, and so may a chat message's together (CHAT_ATTACHMENTS_MAX_BYTES), which crosses
  // as base64 in the JSON command, about 33.4 MB. The owner's login proxy would cut a larger body at 10 MB, and a cut
  // body fails as "Commands must be JSON.", so this leaves room for both.
  experimental: { proxyClientMaxBodySize: "40mb" },
  serverExternalPackages: ["@slack/bolt", "@ai-hero/sandcastle", "@anthropic-ai/claude-agent-sdk"],
};

export default config;
