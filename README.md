# Council MCP

MCP server that fans out prompts to Gemini, Grok, and DeepSeek in parallel and returns structured consensus results.

## Install

```bash
git clone git@github.com:bradley1320/council-mcp.git
cd council-mcp
npm install
npm run build
```

## Configure

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

| Variable | Required | Description |
|----------|----------|-------------|
| `XAI_API_KEY` | For Grok | xAI API key (free with data sharing) |
| `OLLAMA_HOST` | No | Ollama host (default: `localhost`) |
| `OLLAMA_PORT` | No | Ollama port (default: `11434`) |
| `OLLAMA_MODEL` | No | Ollama model (default: `deepseek-r1`) |
| `COUNCIL_TIMEOUT_MS` | No | Per-provider timeout in ms (default: `120000`) |
| `GEMINI_MODEL` | No | Gemini model override |

## Available Providers

| Provider | How It Connects | Setup |
|----------|----------------|-------|
| **Gemini** | CLI subprocess | `npm install -g @google/gemini-cli` then run `gemini` once to authenticate |
| **Grok** | xAI REST API | Set `XAI_API_KEY` in `.env` |
| **DeepSeek** | Ollama localhost | Install [Ollama](https://ollama.ai), run `ollama pull deepseek-r1`, then `ollama serve` |

The server gracefully degrades — if a provider is unavailable, it queries the others. Two opinions are better than none.

## Add to Claude Code

Add to your Claude Code MCP settings (`~/.claude/claude_desktop_config.json` or project `.mcp.json`):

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

## Tools

### `council_audit`

Fan out a review prompt to all available providers and get structured consensus.

**Parameters:**
- `brief` (string, required) — The full context and question. Include relevant code, specs, or context.
- `focus` (enum, optional) — Review type: `security`, `architecture`, `sanity-check`, `edge-cases`, `general` (default)
- `providers` (array, optional) — Specific providers to query. Omit to query all available.

**Returns:** JSON with `consensus`, `disagreements`, `recommendations`, `raw_responses`, and `metadata`.

### `council_status`

Check which providers are currently available.

**Returns:** JSON with provider availability status.

## Example Usage

From Claude Code:

```
Use council_audit to review this authentication module for security issues.
```

Response structure:

```json
{
  "providers_queried": ["gemini", "grok", "deepseek"],
  "providers_responded": ["gemini", "grok"],
  "providers_failed": [{"provider": "deepseek", "reason": "timeout"}],
  "consensus": ["Use parameterized queries to prevent SQL injection"],
  "disagreements": [],
  "recommendations": [
    {"provider": "gemini", "recommendation": "Add CSRF protection"},
    {"provider": "grok", "recommendation": "Implement rate limiting"}
  ],
  "raw_responses": [...],
  "metadata": {"total_latency_ms": 4523, "timestamp": "2026-02-17T..."}
}
```

## Development

```bash
npm run dev       # Watch mode
npm test          # Run tests
npm run build     # Build
npm run lint      # Type check
```

## License

MIT
