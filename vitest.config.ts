import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `.claude/worktrees/` holds throwaway agent checkouts — whole stale
    // copies of this repo. Vitest's default glob swept them in and ran them
    // as if they were the suite, so the reported test count included a
    // second, older version of the code. Local scratch is not the suite.
    exclude: [...configDefaults.exclude, ".claude/**"],
  },
});
