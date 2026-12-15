# Council MCP

Council MCP is an MCP server that lets Claude Code hand a task to Gemini, Grok or DeepSeek, sending it to the one model best suited to the job and asking all three only when a second opinion is worth it.

## Quick start

You need Node.js 20 or later and an API key for at least one provider.

```bash
git clone git@github.com:bradley1320/council-mcp.git
cd council-mcp
npm install
npm run build
cp .env.example .env          # add XAI_API_KEY and/or DEEPSEEK_API_KEY
claude mcp add council -- node "$PWD/dist/index.js"
```

Then ask Claude Code: *"Use council_status to check the providers."* It sends each provider a real
request and tells you which ones can answer, and how to fix the ones that can't. On first start the
server downloads a small local embedding model (all-MiniLM-L6-v2) that it uses to classify tasks.

Gemini runs through the [Gemini CLI](https://github.com/google-gemini/gemini-cli) and needs an API
key; see [Providers](docs/reference.md#providers).

## A real run

![council_route classifying a JavaScript bug as code-reasoning and routing it to Grok](docs/real-run.png)

One `council_route` call, made on 15 December 2026 over the same stdio connection Claude Code
uses. The prompt contains a code block, so the rule-based first layer of the classifier labelled it
`code-reasoning` with confidence 0.90 and sent it to Grok alone. Grok found the bug (`reduce` with
no initial value) in 6.2 seconds. No other provider was called.

## Tools

| Tool | What it does |
|---|---|
| `council_route` | Classifies a task, picks a strategy (one provider, all of them, or a chain) and runs it. Costly or uncertain routes wait for your approval first. |
| `council_classify` | Shows how a task would be routed, without running it. |
| `council_pipeline` | Chains providers: each step gets the previous step's answer. |
| `council_audit` | Asks every provider in parallel and returns all the answers side by side. |
| `council_status` | Checks that each provider can really answer, and names the fix when one can't. |

## What it does not do

- When several providers answer, the `consensus` and `disagreements` fields group sentences that
  share wording. They do not check that the models agree, so read the answers themselves.
- Routing history scores each provider on how often it answers without an error. That is
  reliability, not answer quality.
- Gemini calls go through the Gemini CLI, which keeps retrying while Google reports overload. A
  Gemini call can take up to three minutes before the route falls back to another provider.

## More

[docs/reference.md](docs/reference.md) covers what's new in v2, every tool parameter,
configuration, telemetry, and the architecture. Run the tests with `npm test`; CI runs the build,
type-check and tests on every pull request.

MIT License.
