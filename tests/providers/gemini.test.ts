import { describe, it, expect, vi, beforeEach } from "vitest";
import { GeminiProvider } from "../../src/providers/gemini.js";
import * as child_process from "node:child_process";
import * as fs from "node:fs";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { sep } from "node:path";

vi.mock("node:child_process");
vi.mock("node:fs");

function createMockChildProcess() {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: Readable;
    stderr: Readable;
    kill: ReturnType<typeof vi.fn>;
  };
  proc.stdout = new Readable({ read() {} });
  proc.stderr = new Readable({ read() {} });
  proc.kill = vi.fn();
  return proc;
}

/**
 * Mocks execFile to handle both 3-arg and 4-arg overloads.
 * execFile(cmd, args, cb) OR execFile(cmd, args, opts, cb)
 */
function mockExecFileSequence(responses: Array<{ err: Error | null; stdout: string }>) {
  let callIndex = 0;
  vi.mocked(child_process.execFile).mockImplementation(
    ((...args: unknown[]) => {
      const cb = args[args.length - 1] as Function;
      const resp = responses[callIndex++];
      if (resp) {
        cb(resp.err, resp.stdout, "");
      }
      return new EventEmitter();
    }) as typeof child_process.execFile
  );
}

/**
 * Pretend gemini-cli is installed, declaring `entry` as its bin.
 *
 * Every one of these tests used to pass without a filesystem at all, because
 * resolution never checked the path it built. That is exactly the bug: the
 * package moved its entry from dist/index.js to bundle/gemini.js and the
 * resolver went on confidently returning a path to nothing.
 */
function mockInstalledCli(entry: string, present: string[] = [entry]) {
  vi.mocked(fs.readFileSync).mockReturnValue(
    JSON.stringify({ bin: { gemini: entry } }) as never
  );
  vi.mocked(fs.existsSync).mockImplementation((p) =>
    present.some((rel) => String(p).endsWith(rel.replace(/\//g, sep)))
  );
}

/** Verbatim from gemini-cli 0.58 on an account it will not serve. */
const TIER_ERROR =
  "Error authenticating: IneligibleTierError: This client is no longer supported for " +
  "Gemini Code Assist for individuals. To continue using Gemini, please migrate to the " +
  "Antigravity suite of products: https://antigravity.google\n" +
  "  ineligibleTiers: [ { reasonCode: 'UNSUPPORTED_CLIENT', tierId: 'free-tier' } ]";

/**
 * Verbatim from gemini-cli 0.58 on an API key Google accepted, 2026-12-15:
 * every model answered this, and the CLI gave up after its own retries.
 */
const OVERLOAD_ERROR =
  'Attempt 3 failed with status 503. Retrying with backoff... _ApiError: {"error":{"message":"{\\n  \\"error\\": ' +
  '{\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand. Spikes in ' +
  'demand are usually temporary. Please try again later.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n"}}';

/** Verbatim from the same key, same day, with GEMINI_MODEL=gemini-2.5-pro. */
const RETIRED_MODEL_ERROR =
  "ModelNotFoundError: This model models/gemini-2.5-pro is no longer available to new users. " +
  "Please update your code to use models/gemini-3.8-flash for the latest features and improvements.";

/** The second gate, which fires independently of authentication. */
const TRUST_ERROR =
  "Gemini CLI is not running in a trusted directory. To proceed, either use `--skip-trust`, " +
  "set the `GEMINI_CLI_TRUST_WORKSPACE=true` environment variable, or trust this directory " +
  "in interactive mode.";

describe("GeminiProvider", () => {
  let provider: GeminiProvider;

  beforeEach(() => {
    provider = new GeminiProvider();
    vi.restoreAllMocks();
    mockInstalledCli("bundle/gemini.js");
  });

  it("should have the correct name", () => {
    expect(provider.name).toBe("gemini");
  });

  describe("isAvailable", () => {
    it("should return true when gemini CLI is found on PATH and version check passes", async () => {
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },  // where/which
        { err: null, stdout: "1.0.0" },                     // version check
      ]);

      const result = await provider.isAvailable();
      expect(result).toBe(true);
    });

    it("should return false when gemini CLI is not on PATH", async () => {
      mockExecFileSequence([
        { err: new Error("not found"), stdout: "" },
      ]);

      const result = await provider.isAvailable();
      expect(result).toBe(false);
    });

    it("resolves the entry point the package declares, not a remembered one", async () => {
      // The regression. gemini-cli 0.58 ships bundle/gemini.js and has no
      // dist/ at all; the old resolver returned the dist path regardless and
      // the CLI read as uninstalled.
      mockInstalledCli("bundle/gemini.js");
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },
        { err: null, stdout: "0.58.0" },
      ]);

      expect(await provider.isAvailable()).toBe(true);
    });

    it("falls back to a known layout when the manifest cannot be read", async () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => {
        throw new Error("ENOENT");
      });
      vi.mocked(fs.existsSync).mockImplementation((p) =>
        String(p).endsWith(["bundle", "gemini.js"].join(sep))
      );
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },
        { err: null, stdout: "0.58.0" },
      ]);

      expect(await provider.isAvailable()).toBe(true);
    });

    it("returns false when the package is installed but has no runnable entry", async () => {
      // Distinct from "not on PATH", and the case that made this bug look
      // like a missing install for as long as it did.
      mockInstalledCli("bundle/gemini.js", []);
      mockExecFileSequence([{ err: null, stdout: "/usr/local/bin/gemini\n" }]);

      expect(await provider.isAvailable()).toBe(false);
    });

    it("should return false when version check fails", async () => {
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },
        { err: new Error("version failed"), stdout: "" },
      ]);

      const result = await provider.isAvailable();
      expect(result).toBe(false);
    });
  });

  describe("query", () => {
    beforeEach(async () => {
      // Resolve script path by running isAvailable first
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },
        { err: null, stdout: "1.0.0" },
      ]);
      await provider.isAvailable();
      vi.restoreAllMocks();
    });

    it("should return a successful response", async () => {
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const promise = provider.query("test prompt", 30000);

      setTimeout(() => {
        proc.stdout.push("Test response from Gemini");
        proc.stdout.push(null);
        proc.stderr.push(null);
        proc.emit("close", 0);
      }, 10);

      const result = await promise;
      expect(result.provider).toBe("gemini");
      expect(result.status).toBe("success");
      expect(result.response).toBe("Test response from Gemini");
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it("should return an error when CLI exits with non-zero code", async () => {
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const promise = provider.query("test prompt", 30000);

      setTimeout(() => {
        proc.stdout.push(null);
        proc.stderr.push("Some error occurred");
        proc.stderr.push(null);
        proc.emit("close", 1);
      }, 10);

      const result = await promise;
      expect(result.status).toBe("error");
      expect(result.error).toContain("Some error occurred");
    });

    it("should return an error when spawn fails", async () => {
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const promise = provider.query("test prompt", 30000);

      setTimeout(() => {
        proc.emit("error", new Error("spawn failed"));
      }, 10);

      const result = await promise;
      expect(result.status).toBe("error");
      expect(result.error).toContain("Failed to spawn gemini CLI");
    });

    it("should timeout when CLI takes too long", async () => {
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const result = await provider.query("test prompt", 50);
      expect(result.status).toBe("timeout");
      expect(result.error).toContain("Timed out");
      expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
    });

    it("should return error when script path not resolved", async () => {
      const freshProvider = new GeminiProvider();
      const result = await freshProvider.query("test prompt", 30000);
      expect(result.status).toBe("error");
      expect(result.error).toContain("could not be resolved");
    });

    it("should pass GEMINI_MODEL env var as -m flag", async () => {
      vi.stubEnv("GEMINI_MODEL", "gemini-2.0-flash");
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const promise = provider.query("test prompt", 30000);

      setTimeout(() => {
        proc.stdout.push("response");
        proc.stdout.push(null);
        proc.stderr.push(null);
        proc.emit("close", 0);
      }, 10);

      await promise;

      const spawnArgs = vi.mocked(child_process.spawn).mock.lastCall![1] as string[];
      expect(spawnArgs).toContain("-m");
      expect(spawnArgs).toContain("gemini-2.0-flash");
      expect(spawnArgs).toContain("-p");
      expect(spawnArgs).toContain("test prompt");

      vi.unstubAllEnvs();
    });

    it("classifies an auth refusal so callers can tell it from a missing install", async () => {
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      const promise = provider.query("test prompt", 30000);
      setTimeout(() => {
        proc.stdout.push(null);
        proc.stderr.push(TIER_ERROR);
        proc.stderr.push(null);
        proc.emit("close", 1);
      }, 10);

      const result = await promise;
      expect(result.readiness).toBe("blocked");
      expect(result.remedy).toMatch(/re-authenticate/i);
      expect(result.error).toContain("IneligibleTierError");
    });
  });

  /**
   * The bug these cover: `--version` exits 0 on a CLI that is authenticated as
   * nobody, so the council reported gemini available while it failed every
   * single query. A probe that does not reach the model cannot see that.
   */
  describe("checkHealth", () => {
    /** One resolve of the CLI path, then one spawned probe query. */
    function mockProbe(opts: { code?: number; stdout?: string; stderr?: string; hang?: boolean }) {
      mockExecFileSequence([{ err: null, stdout: "/usr/local/bin/gemini\n" }]);
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);

      if (!opts.hang) {
        setTimeout(() => {
          if (opts.stdout) proc.stdout.push(opts.stdout);
          proc.stdout.push(null);
          if (opts.stderr) proc.stderr.push(opts.stderr);
          proc.stderr.push(null);
          proc.emit("close", opts.code ?? 0);
        }, 10);
      }
      return proc;
    }

    it("reports blocked when the CLI runs fine but cannot authenticate", async () => {
      // The exact shape of the regression: the cheap check passes...
      mockExecFileSequence([
        { err: null, stdout: "/usr/local/bin/gemini\n" },
        { err: null, stdout: "0.58.0" },
      ]);
      expect(await provider.isAvailable()).toBe(true);

      // ...and the live probe still finds a provider that cannot answer.
      vi.restoreAllMocks();
      mockInstalledCli("bundle/gemini.js");
      mockProbe({ code: 1, stderr: TIER_ERROR });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.readiness).not.toBe("ready");
    });

    it("keeps the CLI's own words — they name the actual fix", async () => {
      mockProbe({ code: 1, stderr: TIER_ERROR });

      const health = await provider.checkHealth();
      expect(health.detail).toContain("IneligibleTierError");
      expect(health.detail).toContain("antigravity.google");
      expect(health.remedy).toMatch(/re-authenticate/i);
      expect(health.remedy).toMatch(/GEMINI_API_KEY|different Google account/i);
    });

    it("names the trust fix when the CLI refuses its working directory", async () => {
      mockProbe({ code: 55, stderr: TRUST_ERROR });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.remedy).toContain("GEMINI_CLI_TRUST_WORKSPACE");
    });

    it("reports both fixes when both gates fire on one run", async () => {
      // What the CLI actually does: refuses the directory AND the account.
      // Reporting only the first leaves it exactly as broken.
      mockProbe({ code: 55, stderr: `${TIER_ERROR}\n${TRUST_ERROR}` });

      const health = await provider.checkHealth();
      expect(health.remedy).toContain("GEMINI_CLI_TRUST_WORKSPACE");
      expect(health.remedy).toMatch(/re-authenticate/i);
    });

    it("reports a 503 overload as unavailable — Google's outage, not a bad key", async () => {
      mockProbe({ code: 1, stderr: OVERLOAD_ERROR });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(health.detail).toContain("high demand");
      expect(health.remedy).toMatch(/Google's side/);
      expect(health.remedy).not.toMatch(/re-authenticate/i);
    });

    it("names GEMINI_MODEL when Google has retired the model", async () => {
      mockProbe({ code: 1, stderr: RETIRED_MODEL_ERROR });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.detail).toContain("gemini-3.8-flash");
      expect(health.remedy).toContain("GEMINI_MODEL");
    });

    it("prefers the human fix when a refusal follows retried 503s", async () => {
      mockProbe({ code: 1, stderr: `${OVERLOAD_ERROR}\n${RETIRED_MODEL_ERROR}` });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.remedy).toContain("GEMINI_MODEL");
    });

    it("still reports blocked for a failure it cannot classify", async () => {
      mockProbe({ code: 3, stderr: "something nobody has seen before" });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("blocked");
      expect(health.detail).toContain("something nobody has seen before");
    });

    it("reports ready when the probe query is actually answered", async () => {
      mockProbe({ code: 0, stdout: "OK" });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("ready");
    });

    it("reports unavailable — not blocked — when no CLI can be resolved", async () => {
      mockExecFileSequence([{ err: new Error("not found"), stdout: "" }]);

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(health.remedy).toContain("npm install -g @google/gemini-cli");
    });

    it("reports unavailable when the probe hangs — a stall is not a refusal", async () => {
      vi.stubEnv("COUNCIL_HEALTH_PROBE_TIMEOUT_MS", "50");
      const proc = mockProbe({ hang: true });

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
      vi.unstubAllEnvs();
    });

    it("surfaces what the CLI printed before it stalled", async () => {
      // The CLI retries a 503 quietly instead of exiting, so the reason is in
      // the buffer while the process looks merely slow. Reporting only "it
      // timed out" hides an upstream outage behind a latency complaint.
      vi.stubEnv("COUNCIL_HEALTH_PROBE_TIMEOUT_MS", "60");
      mockExecFileSequence([{ err: null, stdout: "/usr/local/bin/gemini\n" }]);
      const proc = createMockChildProcess();
      vi.mocked(child_process.spawn).mockReturnValue(proc as never);
      setTimeout(() => proc.stderr.push("ApiError: overloaded\n  status: 503"), 5);

      const health = await provider.checkHealth();
      expect(health.readiness).toBe("unavailable");
      expect(health.detail).toContain("503");
      expect(health.remedy).toContain("503");
      expect(health.remedy).toMatch(/still retrying/);
      vi.unstubAllEnvs();
    });

    it("probes with the same flags a real query uses", async () => {
      // A probe more permissive than the real call would pass on a CLI that
      // then fails every real one — the same bug, one layer down.
      mockProbe({ code: 0, stdout: "OK" });
      await provider.checkHealth();

      const spawnArgs = vi.mocked(child_process.spawn).mock.lastCall![1] as string[];
      expect(spawnArgs).toContain("-p");
      expect(spawnArgs).not.toContain("--skip-trust");
      expect(spawnArgs).not.toContain("--yolo");
    });
  });
});
