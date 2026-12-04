import type { NextConfig } from "next";

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: ["@software-factory/foreman", "@software-factory/slack", "@software-factory/brain-git"],
  // Bolt (and the Socket Mode client under it) runs as plain Node, unbundled.
  serverExternalPackages: ["@slack/bolt"],
};

export default config;
