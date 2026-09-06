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
  });
});
