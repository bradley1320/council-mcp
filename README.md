# Council MCP

MCP server that gives Claude Code intelligent multi-model routing across Gemini, Grok, and DeepSeek. Classifies tasks, selects the optimal provider or strategy, and executes — returning structured results.

## What's New in v2

v1 had one tool (`council_audit`) that fan-out queried all providers. v2 adds intelligent routing:

- **Tri-layer classifier** — Heuristic (<2ms) → Semantic/MiniLM (~30ms) → LLM/DeepSeek (~500ms). Short-circuits at first confident result.
- **Six task categories** — `quick-check`, `code-reasoning`, `deep-research`, `multimodal`, `creative`, `audit`. Each maps to an optimal provider and strategy.
- **Three routing strategies** — `single` (fastest provider), `consensus` (parallel fan-out), `pipeline` (sequential chain).
- **Approval gating** — Cost and confidence-based gates. Auto-approves cheap/confident routes; asks before expensive operations.
- **Telemetry** — JSONL logging of every routing decision for offline analysis and bandit weight updates.
- **Exploration routing** — 5% epsilon-greedy exploration to discover better provider assignments.
- **Per-provider roles** — Custom system prompts per provider on any tool call. Frame Grok as a security expert and Gemini as an architect in the same request.
- **Claude as 4th council member** — Pass `claude_analysis` to inject Claude Code's own work into consensus scoring. Claude appears in `providers_responded` and `raw_responses` alongside the external providers.
- **Circuit breaker** — Tracks provider health. After 3 consecutive failures, a provider is marked degraded and skipped until it recovers (configurable threshold and cooldown).
- **Response filter** — Automatically removes junk responses (too short, refusal boilerplate) before consensus analysis. Filtered responses are reported separately.
- **Per-provider timeouts** — Each provider has its own timeout in `routing_config.yaml` instead of a single global value.

## Task Categories

| Category | Description | Default Strategy | Primary Provider |
|----------|-------------|-----------------|-----------------|
| `quick-check` | Fact lookup, basic Q&A, formatting | single | DeepSeek |
| `code-reasoning` | Debugging, refactoring, code generation | single | Grok |
| `deep-research` | Large context synthesis, codebase analysis | single | Gemini |
| `multimodal` | Image analysis, diagrams, screenshots | single | Gemini |
| `creative` | Brainstorming, writing, drafting | single | Grok |
| `audit` | Security review, compliance, consensus-critical | consensus | All |

The classifier auto-detects the category. Heuristic triggers (token count, MIME type, code blocks) short-circuit; ambiguous prompts fall through to semantic and LLM layers.

## Tools

### `council_classify`

Dry-run classification preview. Shows how the router would handle a task without executing.

```
Use council_classify to check how "Debug this async handler" would be routed.
```

**Parameters:**
- `prompt` (string) — The task to classify
- `context` (string, optional) — Supporting code or documentation

**Returns:** `task_type`, `confidence`, `recommended_strategy`, `recommended_provider`, `estimated_cost_usd`, `requires_approval`, and classifier metadata.

<details>
<summary>Example response</summary>

```json
{
  "task_type": "code-reasoning",
  "confidence": 0.91,
  "classifier_method": "semantic",
  "recommended_strategy": "single",
  "recommended_provider": "grok",
  "fallback_provider": "deepseek",
  "estimated_cost_usd": 0.002,
  "estimated_latency_ms": 35000,
  "requires_approval": false,
  "rationale": "Contains debugging keywords; semantic similarity 0.91 to code-reasoning cluster"
}
```

</details>

### `council_route`

The primary v2 entry point. Classifies, gates, and executes in one call.

```
Use council_route to debug this function that returns undefined.
```

**Parameters:**
- `prompt` (string) — The task to route and execute
- `context` (string, optional) — Supporting documentation or code
- `focus` (string, optional) — Focus area (e.g., `security`, `performance`)
- `strategy_override` (enum, optional) — Force `single`, `consensus`, or `pipeline`
- `provider_override` (enum, optional) — Force `gemini`, `grok`, or `deepseek`
- `auto_approve` (boolean, default: false) — Skip the approval gate
- `roles` (object, optional) — Per-provider system prompts. Map of provider name to role instruction, e.g. `{"grok": "You are a security expert."}`
- `claude_analysis` (string, optional) — Claude Code's own analysis to include as a 4th council member in consensus scoring

**Approval parameters** (for resuming a pending approval):
- `approval_id` (string, UUID) — Resume a pending approval
- `approved` (boolean) — Approve (`true`) or reject (`false`)
- `override_strategy` (enum, optional) — Override strategy when approving: `single`, `consensus`, `pipeline`
- `override_provider` (enum, optional) — Override provider when approving: `gemini`, `grok`, `deepseek`

**Returns:** `completed` with response and routing metadata, `pending_approval` with cost estimate and approval ID, `rejected`, or `error`.

<details>
<summary>Example response (completed)</summary>

```json
{
  "status": "completed",
  "task_type": "code-reasoning",
  "strategy_used": "single",
  "providers_used": ["grok"],
  "response": "The function returns undefined because...",
  "routing_metadata": {
    "classifier_method": "heuristic",
    "confidence": 0.90,
    "cost_usd": 0.00,
    "latency_ms": 34200,
    "fallback_triggered": false,
    "exploration_route": false
  }
}
```

</details>

<details>
<summary>Example response (pending approval)</summary>

```json
{
  "status": "pending_approval",
  "approval_id": "route_1709abc",
  "task_type": "audit",
  "recommended_strategy": "consensus",
  "providers": ["gemini", "grok", "deepseek"],
  "estimated_cost_usd": 0.42,
  "requires_approval_because": "Estimated cost ($0.42) exceeds auto-approve threshold ($0.15)",
  "message": "Approve, reject, or override strategy."
}
```

To approve, call `council_route` again:

```json
{
  "prompt": "",
  "approval_id": "route_1709abc",
  "approved": true
}
```

</details>

### `council_pipeline`

Sequential multi-model orchestration. Each step's output feeds the next.

```
Use council_pipeline with initial_prompt "Review this auth code" and steps:
  1. grok: "Identify security vulnerabilities"
  2. deepseek: "Propose fixes for each vulnerability found"
```

**Parameters:**
- `initial_prompt` (string) — The starting task
- `context` (string, optional) — Supporting context for all steps
- `steps` (array, 2-5 items) — Each with `provider`, `instruction`, and optional `inject_previous` (default: true)
- `roles` (object, optional) — Per-provider system prompts. Map of provider name to role instruction.

**Returns:** `pipeline_trace` with per-step results, `final_output`, cost, and latency.

<details>
<summary>Example response</summary>

```json
{
  "status": "completed",
  "steps_executed": 2,
  "final_output": "Here are the proposed fixes for each vulnerability...",
  "pipeline_trace": [
    {
      "step": 1,
      "provider": "grok",
      "instruction": "Identify security vulnerabilities",
      "latency_ms": 35000,
      "output_preview": "Found 3 vulnerabilities: 1) SQL injection in..."
    },
    {
      "step": 2,
      "provider": "deepseek",
      "instruction": "Propose fixes for each vulnerability found",
      "latency_ms": 1800,
      "output_preview": "Fix 1: Use parameterized queries instead of..."
    }
  ],
  "total_cost_usd": 0.001,
  "total_latency_ms": 36800
}
```

</details>

### `council_audit`

Original v1 fan-out tool. Queries all providers in parallel and returns structured consensus.

```
Use council_audit to review this authentication module for security issues.
```

**Parameters:**
- `brief` (string) — Full context and question
- `focus` (enum, optional) — `security`, `architecture`, `sanity-check`, `edge-cases`, `general` (default)
- `providers` (array, optional) — Specific providers to query
- `roles` (object, optional) — Per-provider system prompts. Map of provider name to role instruction.
- `claude_analysis` (string, optional) — Claude Code's own analysis to include as a 4th council member. When provided, `"claude"` appears in `providers_responded` and `raw_responses`.

**Returns:** `consensus`, `disagreements`, `recommendations`, `raw_responses`, and `metadata`. If `claude_analysis` was provided, the response also includes a `claude_analysis` field.

<details>
<summary>Example response</summary>

```json
{
  "providers_queried": ["gemini", "grok", "deepseek"],
  "providers_responded": ["gemini", "grok", "deepseek", "claude"],
  "consensus": ["The authentication module has three critical issues..."],
  "disagreements": [
    {
      "topic": "Session token storage",
      "positions": {
        "gemini": "Use HttpOnly cookies",
        "grok": "Use localStorage with encryption",
        "deepseek": "Use HttpOnly cookies",
        "claude": "Use HttpOnly cookies"
      }
    }
  ],
  "recommendations": [
    { "provider": "grok", "recommendation": "Implement rate limiting on login endpoint" },
    { "provider": "deepseek", "recommendation": "Switch from MD5 to bcrypt for password hashing" }
  ],
  "raw_responses": [
    { "provider": "gemini", "response": "...", "latencyMs": 78000 },
    { "provider": "grok", "response": "...", "latencyMs": 14000 },
    { "provider": "deepseek", "response": "...", "latencyMs": 2400 },
    { "provider": "claude", "response": "...", "latencyMs": 0 }
  ],
  "metadata": {
    "total_latency_ms": 82000,
    "timestamp": "2026-03-05T19:21:00.000Z"
  },
  "claude_analysis": "Claude's independent analysis text..."
}
```

</details>

### `council_status`

Health check showing provider readiness, classifier status, routing history stats, and configuration.

This tool **probes each provider live**, with a real authenticated request, so it takes a few
seconds rather than milliseconds. That is deliberate. A check that only asks whether a binary
starts or whether an API key is present will report a provider healthy while it refuses every
single call — see [Provider readiness](#provider-readiness).

**Returns:**
- **Provider readiness** — `ready` / `blocked` / `unavailable` per provider, with the provider's own error text and a suggested fix
- **Warnings** — Surfaced at the top level when a provider is reachable but refusing requests
- **Classifier layer health** — Heuristic, semantic, and LLM layers with individual status
- **Routing history stats** — Total records, date range, recent success rate
- **Router config** — Version, exploration rate, auto-approve threshold, fallback strategy

<details>
<summary>Example response</summary>

```json
{
  "providers": [
    {
      "name": "gemini",
      "available": false,
      "readiness": "blocked",
      "detail": "Error authenticating: IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals…",
      "remedy": "gemini-cli runs but its account was refused. Run `gemini` interactively and re-authenticate. …",
      "probe_latency_ms": 3154
    },
    {
      "name": "grok",
      "available": true,
      "readiness": "ready",
      "detail": "xAI accepted the API key.",
      "probe_latency_ms": 192
    },
    {
      "name": "deepseek",
      "available": true,
      "readiness": "ready",
      "detail": "DeepSeek accepted the API key.",
      "probe_latency_ms": 412
    }
  ],
  "available_count": 2,
  "total_count": 3,
  "warnings": [
    "gemini is reachable but refusing requests: Error authenticating: IneligibleTierError…"
  ],
  "classifier": {
    "heuristic": { "status": "ready" },
    "semantic": { "status": "ready" },
    "llm": { "status": "ready" }
  },
  "history": {
    "totalRecords": 3931,
    "dateRange": { "earliest": "…", "latest": "…" },
    "recentSuccessRate": 0.54
  },
  "router_config": { "version": "2.0", "exploration_rate": 0.05 },
  "circuit_breaker": {}
}
```

</details>

## Prerequisites

- Node.js 20+
- At least one provider API key (see [Configure](#configure))
- Gemini CLI installed globally if using Gemini: `npm install -g @google/gemini-cli`

## Quick Start

```bash
git clone git@github.com:bradley1320/council-mcp.git
cd council-mcp
npm install && npm run build
npx tsx scripts/generate-embeddings.ts
cp .env.example .env   # add your API keys
```

Test with a classification dry-run:

```
Use council_classify to check how "What does HTTP 404 mean?" would be routed.
```

## Install

```bash
git clone git@github.com:bradley1320/council-mcp.git
cd council-mcp
npm install
npm run build
npx tsx scripts/generate-embeddings.ts
```

The last step generates reference vectors for the semantic classifier layer. Only needed once (or after modifying seed prompts).

## Configure

```bash
cp .env.example .env
```

Edit `.env` with your provider credentials:

| Variable | Required | Description |
|----------|----------|-------------|
| `DEEPSEEK_API_KEY` | For DeepSeek cloud | DeepSeek API key. Falls back to Ollama if unset. |
| `XAI_API_KEY` | For Grok | xAI API key (free with data sharing) |
| `GEMINI_MODEL` | No | Gemini model override |
| `GROK_MODEL` | No | Grok model override (default: `grok-4-1-fast-reasoning`) |
| `DEEPSEEK_MODEL` | No | DeepSeek cloud model override (default: `deepseek-chat`) |
| `OLLAMA_HOST` | No | Ollama host (default: `localhost`) |
| `OLLAMA_PORT` | No | Ollama port (default: `11434`) |
| `OLLAMA_MODEL` | No | Ollama model (default: `deepseek-r1`) |
| `COUNCIL_TIMEOUT_MS` | No | Per-provider timeout in ms (default: `120000`) |

### Routing Configuration

The routing behavior is configured in `config/routing_config.yaml`. Key settings:

| Setting | Default | Description |
|---------|---------|-------------|
| `classifier.exploration_rate` | `0.05` | Fraction of routes sent to non-primary provider for learning |
| `classifier.semantic_confidence_threshold` | `0.40` | Minimum cosine similarity to accept semantic classification |
| `classifier.llm_confidence_threshold` | `0.70` | Minimum confidence to accept LLM classification |
| `classifier.fallback_strategy` | `consensus` | Strategy used when all classifier layers produce low confidence |
| `cost.auto_approve_threshold_usd` | `0.15` | Below this cost, routes execute without approval |
| `cost.max_single_call_usd` | `1.00` | Hard ceiling per individual API call |
| `cost.consensus_always_requires_approval` | `false` | Require approval for all consensus routes |
| `providers.<name>.default_timeout_ms` | varies | Per-provider timeout (DeepSeek: 30s, Grok: 60s, Gemini: 180s) |
| `circuit_breaker.failure_threshold` | `3` | Consecutive failures before marking a provider degraded |
| `circuit_breaker.recovery_cooldown_ms` | `60000` | Milliseconds before re-probing a degraded provider |
| `consensus.min_providers` | `2` | Minimum valid responses required; fewer triggers `degraded` flag |

## Provider Setup

| Provider | Connection | Setup |
|----------|-----------|-------|
| **Gemini** | CLI subprocess | `npm install -g @google/gemini-cli` then run `gemini` once to authenticate |
| **Grok** | xAI REST API | Set `XAI_API_KEY` in `.env` |
| **DeepSeek** | Cloud API or Ollama | Set `DEEPSEEK_API_KEY` for cloud, or install [Ollama](https://ollama.ai) + `ollama pull deepseek-r1` for local |

The server gracefully degrades — if a provider is unavailable, it routes to the others. Two opinions are better than none.

### Provider readiness

Availability is reported in three states, not two, because "the binary runs" and "the provider can
answer" are different questions:

| State | Meaning | What to do |
|-------|---------|-----------|
| `ready` | A live authenticated probe got an answer back. | Nothing. |
| `blocked` | We reached the provider and it refused: bad or revoked key, wrong account tier, exhausted quota, untrusted workspace. | Fix the credentials or permissions. `council_status` prints the provider's own error and a suggested remedy. |
| `unavailable` | We never reached it: not installed, no key configured, network down, provider 5xx. | Install or configure it, or wait out the outage. |

A `blocked` provider is skipped for routing, and the reason travels with the result — it appears in
`providers_failed[]` on an audit and in `warnings` on `council_status`, rather than disappearing
into a log line.

**Two things specifically catch out the Gemini CLI**, and both look identical to a plain
availability check because `gemini --version` exits 0 through both of them:

- **Wrong account or tier.** An `IneligibleTierError` naming `free-tier` when you pay for Pro means
  the CLI is signed into a different Google account than you expect, or that plan needs an API key
  rather than the CLI's default personal OAuth. Run `gemini` interactively to re-authenticate.
- **Untrusted workspace.** The CLI refuses to run in a directory it has not been told to trust, and
  it inherits whatever directory the MCP server was started in. Set `GEMINI_CLI_TRUST_WORKSPACE=true`
  in `.env` (the spawned CLI inherits it), or trust that directory once in interactive mode.

## Add to Claude Code

Add to your MCP settings (`~/.claude/claude_desktop_config.json` or project `.mcp.json`):

```json
{
  "mcpServers": {
    "council": {
      "command": "node",
      "args": ["<path-to>/council-mcp/dist/index.js"]
    }
  }
}
```

## Development

```bash
npm run dev          # Watch mode
npm test             # Run tests (490 tests)
npm run test:watch   # Watch mode tests
npm run build        # Build
npm run lint         # Type check
```

### Bandit Weight Update

Analyze routing history and suggest provider strength adjustments:

```bash
npx tsx scripts/bandit-update.ts
npx tsx scripts/bandit-update.ts --window-days 14 --alpha 0.5
```

This reads `data/routing_history.json` (JSONL format — one JSON object per line, not a JSON array; parse line-by-line) and outputs suggested changes to `config/routing_config.yaml` provider strengths. Changes are not auto-applied.

## Architecture

```
Claude Code
    │ MCP (stdio)
    ▼
┌────────────────────────────────────────────────┐
│              Council MCP Server                 │
│                                                 │
│  council_classify ─► Tri-Layer Classifier       │
│                       ├─ Heuristic (<2ms)       │
│                       ├─ Semantic/MiniLM (~30ms)│
│                       └─ LLM/DeepSeek (~500ms)  │
│                                                 │
│  council_route ──► Classifier                   │
│                  ► Cost Estimator                │
│                  ► Approval Gate                 │
│                  ► Strategy Executor             │
│                     ├─ single (primary+fallback) │
│                     ├─ consensus (parallel)      │
│                     └─ pipeline (sequential)     │
│                                                 │
│  council_pipeline ─► Sequential Chain           │
│  council_audit ────► Parallel Fan-out (v1)      │
│                                                 │
│  Circuit Breaker ── Provider health tracking    │
│  Response Filter ── Junk/refusal removal        │
│                                                 │
│  Provider Registry                              │
│    ├─ Gemini (CLI)       timeout: 180s          │
│    ├─ Grok (xAI API)     timeout: 60s           │
│    └─ DeepSeek (Cloud/Ollama) timeout: 30s      │
└────────────────────────────────────────────────┘
```

## Contributing

Issues and PRs welcome. Before submitting:

- Run `npm test` — all 490 tests must pass
- Follow conventional commits (`feat:`, `fix:`, `docs:`)

## License

MIT
