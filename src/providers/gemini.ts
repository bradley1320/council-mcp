import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Provider, ProviderHealthReport, ProviderReadiness, ProviderResponse } from "./provider.js";
import { blocked, ready, unavailable } from "./health.js";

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

/**
 * Smallest prompt that still walks the whole path a real query walks.
 * Anything cheaper -- `--version`, `mcp list`, `extensions list` -- returns
 * exit 0 on a CLI that cannot answer a single question, which is the bug.
 */
const PROBE_PROMPT = "Respond with the word OK and nothing else.";

/**
 * Matches the timeout gemini's own profile in routing_config.yaml carries
 * (`default_timeout_ms: 180000`, against `avg_latency_ms: 80000`).
 *
 * This was 30s, picked from watching the failure cases return in 2-4s and one
 * lucky success in 8s. That is far under what this CLI actually costs, and a
 * healthy gemini answering slowly got reported `unavailable` — a false
 * negative, which is the same failure as the false positive this probe exists
 * to remove, only inverted. A probe ceiling has to come from the provider's
 * real latency, not from how fast it fails.
 */
const DEFAULT_PROBE_TIMEOUT_MS = 180_000;

function probeTimeoutMs(): number {
  const raw = parseInt(process.env["COUNCIL_HEALTH_PROBE_TIMEOUT_MS"] ?? "", 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_PROBE_TIMEOUT_MS;
}

/**
 * Refusals the CLI can hand back while running perfectly well.
 *
 * Every one of these exits a process that `--version` said was healthy. They
 * are matched to attach a remedy, never to replace the CLI's own words: the
 * tier error names its own migration URL and the trust error names all three
 * of its own fixes, and that text is what actually unblocks someone.
 */
const REFUSAL_PATTERNS: Array<{ test: RegExp; remedy: string }> = [
  {
    test: /not running in a trusted directory|GEMINI_CLI_TRUST_WORKSPACE|trusted-folders/i,
    remedy:
      "gemini-cli refuses to run in a directory it has not been told to trust, and it inherits whatever directory the MCP server was started in. " +
      "Set GEMINI_CLI_TRUST_WORKSPACE=true in council-mcp's .env (the spawned CLI inherits it), or open that directory once with `gemini` interactively and trust it.",
  },
  {
    test: /IneligibleTierError|UNSUPPORTED_CLIENT|Error authenticating|reauthenticat|not (?:signed|logged) in/i,
    remedy:
      "gemini-cli runs but its account was refused. Run `gemini` interactively and re-authenticate. " +
      "If the reported tier looks wrong for the plan you pay for, the CLI is signed into a different Google account than you expect, or that plan needs an API key (GEMINI_API_KEY) rather than the CLI's default personal OAuth.",
  },
  {
    test: /RESOURCE_EXHAUSTED|quota|rate.?limit|\b429\b/i,
    remedy:
      "The account is out of quota or is being rate limited. Wait for the window to reset, or check usage limits on the Google account the CLI is signed into.",
  },
  {
    // Google retires models for new keys while older CLI releases still
    // default to them, so this arrives on a perfectly valid key.
    test: /ModelNotFoundError|no longer available|\bNOT_FOUND\b/i,
    remedy:
      "The model gemini-cli asked for is retired or unknown to this key. Set GEMINI_MODEL in .env to a current model (Google's message above names one), " +
      "or update the CLI so its default is current: npm install -g @google/gemini-cli@latest",
  },
];

/**
 * Google shedding load. The key was accepted and nothing on this machine is
 * wrong, so this is an outage ("unavailable"), not a refusal ("blocked"):
 * calling it blocked sends someone off to rotate a key that works.
 */
const OVERLOAD_PATTERN = /\b503\b|high demand|overloaded/i;

const OVERLOAD_REMEDY =
  "Google's API answered 503 (overloaded). That is on Google's side: the key was accepted and no setting here needs to change. " +
  "It usually clears on its own; retry later, or route elsewhere with provider_override.";

/**
 * Read a failed CLI run as either a refusal or an outage.
 *
 * Anything that ran and complained is "blocked": the binary is fine and a
 * human has to change something. "unavailable" is reserved for never having
 * reached the CLI at all, so the two states stay actionably different.
 */
function classifyFailure(text: string): { readiness: ProviderReadiness; remedy: string } {
  const remedies = REFUSAL_PATTERNS.filter((p) => p.test.test(text)).map((p) => p.remedy);

  if (remedies.length > 0) {
    // A trust gate and an auth failure can both fire on one run, and fixing
    // only whichever we ranked first leaves it exactly as broken.
    return { readiness: "blocked", remedy: remedies.join(" ") };
  }

  // Checked after the refusals: a run that retried a 503 and then hit a real
  // refusal still needs the human fix more than it needs patience.
  if (OVERLOAD_PATTERN.test(text)) {
    return { readiness: "unavailable", remedy: OVERLOAD_REMEDY };
  }

  return {
    readiness: "blocked",
    remedy:
      "The gemini CLI ran and failed for a reason council-mcp does not recognise. The message above is verbatim from the CLI. " +
      "Reproduce it directly with: gemini -p hello",
  };
}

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

const UNRESOLVED_DETAIL =
  "Gemini CLI could not be resolved: either it is not on PATH " +
  "(npm install -g @google/gemini-cli), or its package is installed " +
  "but no runnable entry point was found inside it.";

const INSTALL_REMEDY = "Install it with: npm install -g @google/gemini-cli";

export class GeminiProvider implements Provider {
  name = "gemini";
  private scriptPath: string | null = null;

  /**
   * Cheap reachability only: is there a CLI here that starts?
   *
   * This deliberately does NOT authenticate. It cannot -- `--version` never
   * touches the auth path, which is precisely why it reported a healthy gemini
   * that then failed every real call. Callers that need to know whether gemini
   * can answer must use checkHealth(); this one exists for the hot path, where
   * a multi-second live probe on every route is not affordable.
   */
  async isAvailable(): Promise<boolean> {
    this.scriptPath = await resolveGeminiScript();
    if (!this.scriptPath) return false;

    return new Promise((resolve) => {
      execFile(process.execPath, [this.scriptPath!, "--version"], (err) => {
        resolve(!err);
      });
    });
  }

  /**
   * Live probe: sends a real prompt down the same path query() uses.
   *
   * It is an ordinary query with a tiny prompt and nothing else -- no extra
   * flags, no different working directory. A probe more permissive than the
   * real call would pass on a CLI that then fails every real one, which is
   * this same bug one layer down.
   */
  async checkHealth(): Promise<ProviderHealthReport> {
    const start = Date.now();

    this.scriptPath = await resolveGeminiScript();
    if (!this.scriptPath) {
      return unavailable(this.name, UNRESOLVED_DETAIL, INSTALL_REMEDY, Date.now() - start);
    }

    const timeout = probeTimeoutMs();
    const result = await this.query(PROBE_PROMPT, timeout);
    const elapsed = Date.now() - start;

    if (result.status === "success") {
      return ready(this.name, "Answered a live probe query.", elapsed);
    }

    if (result.status === "timeout") {
      const detail = result.error ?? `Probe query did not return within ${timeout}ms.`;
      // The CLI retries a 503 silently until our ceiling, so an overload
      // arrives here as a stall with the 503 sitting in its last output.
      const remedy = OVERLOAD_PATTERN.test(detail)
        ? `${OVERLOAD_REMEDY} The CLI was still retrying when the ${timeout}ms probe ceiling ran out.`
        : "The CLI started but never answered. Raise COUNCIL_HEALTH_PROBE_TIMEOUT_MS, or run `gemini -p hello` by hand to see where it stalls.";
      return unavailable(this.name, detail, remedy, elapsed);
    }

    const detail = result.error ?? "Probe query failed.";
    if (result.readiness === "unavailable") {
      return unavailable(this.name, detail, result.remedy ?? INSTALL_REMEDY, elapsed);
    }
    return blocked(this.name, detail, result.remedy ?? classifyFailure(detail).remedy, elapsed);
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
        error: UNRESOLVED_DETAIL,
        readiness: "unavailable",
        remedy: INSTALL_REMEDY,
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
        // The CLI retries a failing backend quietly rather than exiting, so a
        // stall usually has the real reason already sitting in its output -- a
        // 503, a quota message. Discarding that buffer leaves the operator
        // holding "it was slow", which names nothing they can act on.
        const captured = (stderr.trim() || stdout.trim()).slice(-400);
        resolve({
          provider: this.name,
          response: "",
          latencyMs: Date.now() - start,
          status: "timeout",
          error: captured
            ? `Timed out after ${timeoutMs}ms. Last output from the CLI: ${captured}`
            : `Timed out after ${timeoutMs}ms`,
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
          readiness: "unavailable",
          remedy:
            "The CLI script resolved but would not start. Check that the entry point is readable and that node can execute it.",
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
            readiness: "ready",
          });
        } else {
          // The CLI writes its refusals to stderr and exits non-zero. That
          // text is kept intact: the tier error names its own fix, and it was
          // only ever visible at all because a failed audit leaked it.
          const detail = stderr.trim() || `gemini CLI exited with code ${code}`;
          const { readiness, remedy } = classifyFailure(detail);
          resolve({
            provider: this.name,
            response: "",
            latencyMs: Date.now() - start,
            status: "error",
            error: detail,
            readiness,
            remedy,
          });
        }
      });
    });
  }
}
