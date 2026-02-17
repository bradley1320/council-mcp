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
});

export type CouncilAuditInput = z.infer<typeof CouncilAuditInput>;
