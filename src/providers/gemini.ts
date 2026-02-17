import { execFile, spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { Provider, ProviderResponse } from "./provider.js";

const IS_WINDOWS = process.platform === "win32";

/**
 * Resolves the actual gemini CLI script path.
 * On all platforms, npm installs a shell wrapper — we find the underlying
 * Node.js script so we can spawn it directly without shell escaping issues.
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
      // The actual script is at <dir>/node_modules/@google/gemini-cli/dist/index.js
      const binDir = dirname(wrapperPath);
      const scriptPath = join(binDir, "node_modules", "@google", "gemini-cli", "dist", "index.js");
      resolve(scriptPath);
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
        error: "Gemini CLI not found on PATH. Install it: npm install -g @google/gemini-cli",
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
