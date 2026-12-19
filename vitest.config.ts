import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The web app's `@/…` imports, as in apps/web/tsconfig.json.
    alias: { "@/": fileURLToPath(new URL("./apps/web/src/", import.meta.url)) },
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "scripts/*.test.ts"],
    // packages/assistant moved to kobikis/qbot and no longer builds against the Foreman: spec #275's ticket 4 deletes it.
    exclude: [...configDefaults.exclude, "packages/assistant/**"],
  },
});
