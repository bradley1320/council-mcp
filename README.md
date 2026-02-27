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
- `approval_id` / `approved` — Resume a pending approval

**Returns:** `completed` with response and routing metadata, `pending_approval` with cost estimate and approval ID, `rejected`, or `error`.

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

**Returns:** `pipeline_trace` with per-step results, `final_output`, cost, and latency.

### `council_audit`

Original v1 fan-out tool. Queries all providers in parallel and returns structured consensus.

```
Use council_audit to review this authentication module for security issues.
```

**Parameters:**
- `brief` (string) — Full context and question
- `focus` (enum, optional) — `security`, `architecture`, `sanity-check`, `edge-cases`, `general` (default)
- `providers` (array, optional) — Specific providers to query

**Returns:** `consensus`, `disagreements`, `recommendations`, `raw_responses`, and `metadata`.

### `council_status`

Health check showing provider availability, classifier status, routing history stats, and configuration.

## Prerequisites

- Node.js 20+
- At least one provider configured (see below)

## Install

```bash
git clone git@github.com:bradley1320/council-mcp.git
cd council-mcp
npm install
npm run build
```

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
| `GROK_MODEL` | No | Grok model override (default: `grok-3-mini`) |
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
| `cost.auto_approve_threshold_usd` | `0.15` | Below this cost, routes execute without approval |
| `cost.consensus_always_requires_approval` | `false` | Require approval for all consensus routes |

## Provider Setup

| Provider | Connection | Setup |
|----------|-----------|-------|
| **Gemini** | CLI subprocess | `npm install -g @google/gemini-cli` then run `gemini` once to authenticate |
| **Grok** | xAI REST API | Set `XAI_API_KEY` in `.env` |
| **DeepSeek** | Cloud API or Ollama | Set `DEEPSEEK_API_KEY` for cloud, or install [Ollama](https://ollama.ai) + `ollama pull deepseek-r1` for local |

The server gracefully degrades — if a provider is unavailable, it routes to the others. Two opinions are better than none.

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
npm test             # Run tests (346 tests)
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

This reads `data/routing_history.json` and outputs suggested changes to `config/routing_config.yaml` provider strengths. Changes are not auto-applied.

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
│  Provider Registry                              │
│    ├─ Gemini (CLI)                              │
│    ├─ Grok (xAI API)                            │
│    └─ DeepSeek (Cloud API / Ollama)             │
└────────────────────────────────────────────────┘
```

## License

MIT
