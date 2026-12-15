# Council MCP reference

Everything the [README](../README.md) leaves out: what changed in v2, how routing decides, every tool
parameter, configuration, telemetry, and how the server is put together.

## What's new in v2

v1 had one tool, `council_audit`, which sent every prompt to every provider. v2 adds routing:

- **Three-layer classifier.** Deterministic rules first (code blocks, image data, size, `/audit`),
  then a local embedding model (all-MiniLM-L6-v2) compared against seed prompts, then a DeepSeek
  call for whatever is still ambiguous. It stops at the first layer that is confident.
- **Six task categories**, each mapped to a provider and a strategy (table below).
- **Three strategies**: `single` (one provider, with fallback), `consensus` (all providers in
  parallel), `pipeline` (providers in sequence, each fed the previous answer).
- **Approval gate.** Routes that are expensive or low-confidence return `pending_approval` and run
  only after a second call approves them.
- **Telemetry.** Every route is appended to a JSONL history (prompt hashed, never stored).
- **Exploration.** 5% of single-provider routes go to a provider other than the configured primary,
  so the history keeps some data on the alternatives.
- **Per-provider roles.** A system prompt per provider on any call, e.g. Grok as security reviewer
  and Gemini as architect in the same request.
- **Claude as a fourth member.** Pass `claude_analysis` and Claude Code's own answer is returned and
  grouped alongside the providers' answers.
- **Circuit breaker.** After 3 consecutive failures a provider is skipped until a cooldown passes.
- **Junk filter.** Replies under 50 characters or matching refusal boilerplate are dropped before
  grouping and reported in `filtered_responses`.
- **Per-provider timeouts** in `routing_config.yaml` instead of one global value.

## How a route is decided

### Categories

| Category | For | Strategy | Primary | Fallback |
|---|---|---|---|---|
| `quick-check` | Fact lookup, short Q&A, formatting | single | DeepSeek | Grok |
| `code-reasoning` | Debugging, refactoring, code generation | single | Grok | DeepSeek |
| `deep-research` | Large-context synthesis, codebase analysis | single | Gemini | Grok |
| `multimodal` | Images, diagrams, screenshots | single | Gemini | none |
| `creative` | Brainstorming, writing, drafting | single | Grok | Gemini |
| `audit` | Security review, compliance, high-stakes checks | consensus | all | all |

If no classifier layer is confident, the route falls back to `consensus`. All of this lives in
`config/routing_config.yaml`; nothing about routing is hard-coded.

### Approval

A route needs approval when any of these hold:

- the server-side cost estimate is at or above `cost.auto_approve_threshold_usd` (default $0.15);
- the strategy is `consensus` and `cost.consensus_always_requires_approval` is true;
- classifier confidence is below 0.70 and the strategy is not `consensus`.

`auto_approve: true` skips the gate. Pending approvals live in memory and expire after 5 minutes.

## Tools

### `council_route`

Classify, gate, execute.

| Parameter | Type | Notes |
|---|---|---|
| `prompt` | string | The task. |
| `context` | string, optional | Supporting code or documents. |
| `focus` | string, optional | e.g. `security`, `performance`. |
| `strategy_override` | `single` \| `consensus` \| `pipeline` | Skip the classifier's choice. |
| `provider_override` | `gemini` \| `grok` \| `deepseek` | Force one provider. |
| `auto_approve` | boolean, default false | Skip the approval gate. |
| `roles` | object | Provider name → system prompt. |
| `claude_analysis` | string | Claude Code's own answer, added as a fourth member. |
| `approval_id`, `approved` | UUID, boolean | Resume a pending approval. |
| `override_strategy`, `override_provider` | enums | Change the plan while approving. |

Returns `status` of `completed`, `pending_approval`, `rejected` or `error`. A completed route carries
`task_type`, `strategy_used`, `providers_used`, `response` and `routing_metadata`
(`classifier_method`, `confidence`, `latency_ms`, `fallback_triggered`). Consensus routes add the
word-overlap grouping described [below](#what-consensus-and-disagreements-mean), and non-single
routes add `raw_responses`. `routing_metadata.cost_usd` is currently always 0: the cost estimate is
used by the approval gate, but actual spend is not tracked.

To resume a pending approval:

```json
{ "prompt": "", "approval_id": "<uuid from the pending response>", "approved": true }
```

### `council_classify`

Dry run. Takes `prompt` and optional `context`; returns `task_type`, `confidence`,
`classifier_method`, `recommended_strategy`, `recommended_provider`, `fallback_provider`,
`estimated_cost_usd`, `requires_approval` and a `rationale`. Calls no provider, except that the third
classifier layer is itself a DeepSeek call when the first two are unsure.

### `council_pipeline`

`initial_prompt`, optional `context`, optional `roles`, and 2 to 5 `steps`, each with `provider`,
`instruction` and `inject_previous` (default true). Returns `final_output`, a `pipeline_trace` with
per-step status, latency and a 200-character preview, `total_cost_usd` (estimated) and
`total_latency_ms`. A failed step stops the pipeline and returns `status: "error"` with the trace so
far.

### `council_audit`

The v1 tool, unchanged in interface. `brief`, `focus` (`security`, `architecture`, `sanity-check`,
`edge-cases`, `general`), optional `providers`, `roles` and `claude_analysis`. Asks every selected
provider in parallel and returns `providers_queried`, `providers_responded`, `providers_failed`
(with the reason and a suggested fix), every answer in `raw_responses`, and the word-overlap
grouping in `consensus`, `disagreements` and `recommendations`.

### `council_status`

Sends each provider a real, tiny authenticated request, so it takes seconds, not milliseconds. A
check that only asks whether a binary starts reports a provider healthy while it refuses every call.
Returns per-provider readiness (below), top-level `warnings` for providers that are refusing
requests, classifier layer health, routing-history totals and the router configuration.

## What `consensus` and `disagreements` mean

They are a word-overlap heuristic, not an agreement check. The analyzer
(`src/consensus-analyzer.ts`):

1. splits each answer into sentences and keeps each sentence's words, minus stop words;
2. for every pair of sentences from two different providers, takes the Jaccard overlap of those
   word sets;
3. groups pairs at 0.3 or above. If one sentence has more negation words (not, never, avoid,
   instead, but, however…) the pair goes in `disagreements`; otherwise the longer sentence goes in
   `consensus`. Everything unpaired goes in `recommendations`.

What that gets wrong, each case pinned by a test in `tests/consensus-analyzer.test.ts`:

- "Hash passwords with bcrypt" and "Hash passwords with MD5" come out as **consensus**.
- The same advice with an added "but rotate them on login" comes out as a **disagreement**.
- "Use a SQL database" against "Avoid relational databases, use NoSQL" comes out as **neither**.

Treat the grouping as a pointer into `raw_responses`, not as a verdict. The keys keep their v1
names so existing callers do not break.

## Telemetry and answer rates

Every executed route and audit appends one JSON line to `data/routing_history.json`, or to
`COUNCIL_HISTORY_PATH` if set; a pipeline appends one per step plus one for the run. Routes that
stop at the approval gate are logged once they run. Prompts are stored only as a SHA-256 hash. Each record lists `providers_used` (answered) and `providers_failed` (asked, but
returned an error, timed out, was skipped by the circuit breaker, or had its reply dropped as junk).
`agreement_score` is reserved and always null.

Two offline scripts read it:

```bash
npx tsx scripts/analyze-history.ts             # totals, answer rates, classifier mix, latency
npx tsx scripts/bandit-update.ts --window-days=14 --alpha=0.5
```

`bandit-update.ts` computes each provider's **answer rate** per category: usable answers divided
by times asked. It blends that into the configured `provider_strengths` with an exponential moving
average and prints a diff to review; it never edits the config. An answer rate measures
reliability. It does not measure whether an answer was right, and nothing in the history does.
Records written before `providers_failed` existed are skipped, because in them a failure looks the
same as never being asked. Options take `=`; a space-separated value is rejected.

## Configuration

### Environment (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `XAI_API_KEY` | none | Grok. |
| `DEEPSEEK_API_KEY` | none | DeepSeek cloud; without it DeepSeek runs on local Ollama. |
| `GEMINI_API_KEY` | none | Passed through to the Gemini CLI if you prefer it here to the CLI's own key store. |
| `GROK_MODEL` | `grok-4-1-fast-reasoning` | |
| `DEEPSEEK_MODEL` | `deepseek-chat` | |
| `GEMINI_MODEL` | the CLI's default | Must be a model your key can use; see Gemini below. |
| `OLLAMA_HOST`, `OLLAMA_PORT`, `OLLAMA_MODEL` | `localhost`, `11434`, `deepseek-r1` | |
| `COUNCIL_TIMEOUT_MS` | per-provider config | Overrides every provider's timeout. |
| `COUNCIL_HEALTH_PROBE_TIMEOUT_MS` | `180000` | Ceiling for `council_status`'s live probe. |
| `GEMINI_CLI_TRUST_WORKSPACE` | unset | `true` lets the Gemini CLI run in the server's working directory. |
| `COUNCIL_HISTORY_PATH` | `data/routing_history.json` | Where telemetry goes. |

### `config/routing_config.yaml`

| Setting | Default | Purpose |
|---|---|---|
| `classifier.semantic_confidence_threshold` | 0.40 | Minimum cosine similarity to accept the embedding layer. |
| `classifier.llm_confidence_threshold` | 0.70 | Minimum confidence to accept the DeepSeek layer. |
| `classifier.fallback_strategy` | `consensus` | Used when no layer is confident. |
| `classifier.exploration_rate` | 0.05 | Share of single-provider routes sent to a non-primary provider. |
| `cost.auto_approve_threshold_usd` | 0.15 | Estimated cost at which approval is required. |
| `cost.consensus_always_requires_approval` | false | Gate every consensus route. |
| `providers.<name>.default_timeout_ms` | 30s / 60s / 180s | DeepSeek / Grok / Gemini. |
| `circuit_breaker.failure_threshold` | 3 | Consecutive failures before a provider is skipped. |
| `circuit_breaker.recovery_cooldown_ms` | 60000 | Wait before trying it again. |
| `consensus.min_providers` | 2 | Fewer valid answers marks the result `degraded`. |

The semantic layer's reference vectors are committed in `config/reference_embeddings.json`. After
editing the seed prompts in `src/embeddings/reference-prompts.ts`, regenerate them with
`npx tsx scripts/generate-embeddings.ts`.

## Providers

| Provider | Connection | Setup |
|---|---|---|
| Grok | xAI REST API | `XAI_API_KEY` |
| DeepSeek | REST API, or local Ollama | `DEEPSEEK_API_KEY`, or `ollama pull deepseek-r1` |
| Gemini | Gemini CLI subprocess | `npm install -g @google/gemini-cli`, then an API key (below) |

If a provider is down the server routes around it, and says so in the result.

### Readiness

| State | Meaning | What to do |
|---|---|---|
| `ready` | A live authenticated probe got an answer. | Nothing. |
| `blocked` | Reached it and it refused: bad key, wrong tier, quota, retired model, untrusted folder. | Change the credential or setting named in `remedy`. |
| `unavailable` | Never got an answer: not installed, not configured, network down, or the provider is overloaded (5xx). | Install or configure it, or wait. |

### Gemini

The Gemini CLI fails in ways that `gemini --version` cannot see, so `council_status` sends a real
prompt. What it has run into:

- **Personal Google sign-in refused.** Google stopped serving the CLI's "Gemini Code Assist for
  individuals" sign-in, and it fails with `IneligibleTierError … UNSUPPORTED_CLIENT`. Use an API key
  from Google AI Studio instead: choose it in `gemini`'s `/auth`, or set `GEMINI_API_KEY`.
- **503 "model is currently experiencing high demand".** Google is shedding load; the key is fine.
  The CLI retries silently until the timeout, so a Gemini call can take the full 180 s before the
  route falls back. Reported as `unavailable`.
- **`ModelNotFoundError … no longer available to new users`.** The model (from `GEMINI_MODEL`, or
  an old CLI's default) is retired for your key. Set `GEMINI_MODEL` to a current model, or update
  the CLI. Reported as `blocked`.
- **Untrusted directory.** The CLI refuses to run in a folder it has not been told to trust, and it
  inherits the server's working directory. Set `GEMINI_CLI_TRUST_WORKSPACE=true`.

## Architecture

```
Claude Code
    │ MCP over stdio
    ▼
┌──────────────────────────────────────────────────┐
│ council-mcp                                       │
│                                                   │
│ council_classify ─► classifier                    │
│                      ├─ rules (code, images, size)│
│                      ├─ embeddings (MiniLM, local)│
│                      └─ DeepSeek call             │
│ council_route ────► classifier → cost estimate    │
│                     → approval gate → executor    │
│                        ├─ single (with fallback)  │
│                        ├─ consensus (parallel)    │
│                        └─ pipeline (sequential)   │
│ council_pipeline ─► sequential chain              │
│ council_audit ────► parallel fan-out (v1)         │
│ council_status ───► live probe of each provider   │
│                                                   │
│ circuit breaker · junk filter · JSONL telemetry   │
│                                                   │
│ providers: Gemini (CLI) · Grok (API) ·            │
│            DeepSeek (API or Ollama)               │
└──────────────────────────────────────────────────┘
```

## Development

```bash
npm run build     # compile to dist/
npm run lint      # type-check
npm test          # vitest; test runs log to a temp file, never to data/
npm run dev       # tsc --watch
```

CI (`.github/workflows/ci.yml`) runs install, build, type-check and tests on every pull request to
`main`. Commits follow conventional-commit style.
