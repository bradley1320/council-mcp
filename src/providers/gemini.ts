import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Provider, ProviderResponse } from "./provider.js";

const IS_WINDOWS = process.platform === "win32";

const GEMINI_PACKAGE = join("node_modules", "@google", "gemini-cli");

/**
 * Entry points gemini-cli has shipped under, newest first. Only consulted when
 * the package manifest cannot be read; the manifest is the real answer.
 */
const FALLBACK_ENTRIES = [
  join("bundle", "gemini.js"), // 0.5x and later
  join("dist", "index.js"), // earlier releases
];

/** The bin path the package declares for itself, or null if unreadable. */
function entryFromManifest(packageDir: string): string | null {
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    const bin = manifest?.bin;
    const relative = typeof bin === "string" ? bin : bin?.gemini;
    return typeof relative === "string" ? join(packageDir, relative) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the actual gemini CLI script path.
 * On all platforms, npm installs a shell wrapper — we find the underlying
 * Node.js script so we can spawn it directly without shell escaping issues.
 *
 * The path is READ from the package's own manifest rather than assumed, and
 * every candidate is checked for existence before being returned. Both of
 * those are corrections. This hard-coded `dist/index.js`; gemini-cli 0.58
 * ships its entry at `bundle/gemini.js`, and since nothing checked the file
 * was there, the stale path went to node, failed, and surfaced as "gemini
 * unavailable" -- indistinguishable from the CLI not being installed at all.
 */
async function resolveGeminiScript(): Promise<string | null> {
  return new Promise((resolve) => {
    const cmd = IS_WINDOWS ? "where" : "which";
    execFile(cmd, ["gemini"], (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      const wrapperPath = stdout.trim().split(/\r?\n/)[0];
      if (!wrapperPath) {
        resolve(null);
        return;
      }
      // The npm wrapper lives in the same directory as node_modules.
      const packageDir = join(dirname(wrapperPath), GEMINI_PACKAGE);
      const candidates = [
        entryFromManifest(packageDir),
        ...FALLBACK_ENTRIES.map((entry) => join(packageDir, entry)),
      ];
      resolve(candidates.find((path): path is string => !!path && existsSync(path)) ?? null);
    });
  });
}

export class GeminiProvider implements Provider {
  name = "gemini";
  private scriptPath: string | null = null;

  async isAvailable(): Promise<boolean> {
    this.scriptPath = await resolveGeminiScript();
    if (!this.scriptPath) return false;

    return new Promise((resolve) => {
      execFile(process.execPath, [this.scriptPath!, "--version"], (err) => {
        resolve(!err);
      });
    });
  }

  async query(prompt: string, timeoutMs: number): Promise<ProviderResponse> {
    const start = Date.now();

    if (!this.scriptPath) {
      return {
        provider: this.name,
        response: "",
        latencyMs: Date.now() - start,
        status: "error",
        // Two different faults, and the old wording named only one of them --
        // which sent the last person who hit this to reinstall a CLI that was
        // already installed and working.
        error:
          "Gemini CLI could not be resolved: either it is not on PATH " +
          "(npm install -g @google/gemini-cli), or its package is installed " +
          "but no runnable entry point was found inside it.",
      };
    }

    return new Promise((resolve) => {
      const args = [this.scriptPath!];
      const model = process.env["GEMINI_MODEL"];
      if (model) {
        args.push("-m", model);
      }
      // Pass prompt directly as -p arg. Since we spawn node directly
      // (no shell involved), args are passed verbatim — no escaping issues.
      args.push("-p", prompt);

      const proc = spawn(process.execPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";

      proc.stdout.on("data", (data: Buffer) => {
        stdout += data.toString();
      });

      proc.stderr.on("data", (data: Buffer) => {
        stderr += data.toString();
      });

      const timer = setTimeout(() => {
        proc.kill("SIGTERM");
        resolve({
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "timeout",
          error: `Timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      proc.on("error", (err) => {
        clearTimeout(timer);
        resolve({
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "error",
          error: `Failed to spawn gemini CLI: ${err.message}`,
        });
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({
            provider: this.name,
            response: stdout.trim(),
            latencyMs: Date.now() - start,
            status: "success",
          });
        } else {
          resolve({
            provider: this.name,
            response: "",
            latencyMs: Date.now() - start,
            status: "error",
            error: stderr.trim() || `gemini CLI exited with code ${code}`,
          });
        }
      });
    });
  }
}
