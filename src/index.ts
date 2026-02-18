import { config } from "dotenv";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { CouncilEngine } from "./council-engine.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { ProviderRegistry } from "./providers/registry.js";
import { GeminiProvider } from "./providers/gemini.js";
import { GrokProvider } from "./providers/grok.js";
import { DeepSeekProvider } from "./providers/deepseek.js";

// Load .env from project root
const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, "..", ".env") });

// Set up providers
const registry = new ProviderRegistry();
registry.register(new GeminiProvider());
registry.register(new GrokProvider());
registry.register(new DeepSeekProvider());

const analyzer = new ConsensusAnalyzer();
const engine = new CouncilEngine(registry, analyzer);

const server = new McpServer({
  name: "council-mcp",
  version: "0.1.0",
});

// council_audit — fan out a structured prompt to all providers
server.tool(
  "council_audit",
  "Fan out a structured prompt to multiple LLM providers (Gemini, Grok, DeepSeek) in parallel, collect responses, and return structured JSON with consensus items, disagreements, and recommendations.",
  {
    brief: z.string().max(50000).describe(
      "The full context and question to send to all council members. Include relevant code, specs, or context."
    ),
    focus: z.enum([
      "security",
      "architecture",
      "sanity-check",
      "edge-cases",
      "general",
    ]).default("general").describe(
      "What kind of review is this? Helps frame the prompt to each provider."
    ),
    providers: z.array(z.enum(["gemini", "grok", "deepseek"]))
      .optional()
      .describe(
        "Specific providers to query. If omitted, queries all available providers."
      ),
  },
  async (args) => {
    const result = await engine.audit({
      brief: args.brief,
      focus: args.focus,
      providers: args.providers,
    });

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// council_status — show provider availability
server.tool(
  "council_status",
  "Check which LLM providers are currently available for council audits.",
  async () => {
    const allProviders = registry.getAllProviders();
    const available = await registry.getAvailableProviders();
    const availableNames = new Set(available.map((p) => p.name));

    const status = allProviders.map((p) => ({
      name: p.name,
      available: availableNames.has(p.name),
    }));

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            providers: status,
            available_count: available.length,
            total_count: allProviders.length,
          }, null, 2),
        },
      ],
    };
  }
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error("Council MCP server failed to start:", error);
  process.exit(1);
});
