import { rmSync } from "node:fs";
import { TEST_HISTORY_DIR } from "../vitest.config.js";

/** Remove the scratch routing history the suite wrote, before and after. */
export default function setup(): () => void {
  const clean = (): void => rmSync(TEST_HISTORY_DIR, { recursive: true, force: true });
  clean();
  return clean;
}
