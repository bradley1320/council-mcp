import { tmpdir } from "node:os";
import { join } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Routes the suite logs go here, never into data/routing_history.json. Tests
// that assert on records still set their own file with setHistoryPath; this
// catches every test that logs without meaning to. global-setup.ts deletes it.
export const TEST_HISTORY_DIR = join(tmpdir(), "council-mcp-vitest");

export default defineConfig({
  test: {
    // `.claude/worktrees/` holds throwaway agent checkouts — whole stale
    // copies of this repo. Vitest's default glob swept them in and ran them
    // as if they were the suite, so the reported test count included a
    // second, older version of the code. Local scratch is not the suite.
    exclude: [...configDefaults.exclude, ".claude/**"],
    env: {
      COUNCIL_HISTORY_PATH: join(TEST_HISTORY_DIR, "routing_history.json"),
    },
    globalSetup: ["tests/global-setup.ts"],
  },
});
