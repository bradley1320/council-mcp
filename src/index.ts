import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CouncilEngine } from "./council-engine.js";
import { ConsensusAnalyzer } from "./consensus-analyzer.js";
import { ProviderRegistry } from "./providers/registry.js";

const registry = new ProviderRegistry();
const analyzer = new ConsensusAnalyzer();
const engine = new CouncilEngine(registry, analyzer);

const server = new McpServer({
  name: "council-mcp",
  version: "0.1.0",
});

// TODO: Phase 4 — register council_audit and council_status tools

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error: unknown) => {
  console.error("Council MCP server failed to start:", error);
  process.exit(1);
});
