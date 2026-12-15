import { z } from "zod";

export const CouncilAuditInput = z.object({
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
  roles: z.record(z.enum(["gemini", "grok", "deepseek"]), z.string().max(5000))
    .optional()
    .describe(
      "Optional per-provider system prompts. Map of provider name to role instruction."
    ),
  claude_analysis: z.string().max(50000).optional()
    .describe("Claude Code's own analysis, included as a 4th member's answer in raw_responses and in the word-overlap grouping"),
});

export type CouncilAuditInput = z.infer<typeof CouncilAuditInput>;
