/**
 * Junk Response Filter
 *
 * Filters responses before consensus analysis.
 * Removes: short responses (< minLength chars), refusal patterns.
 */
import type { ProviderResponse } from "../providers/provider.js";

export interface FilteredResponses {
  valid: ProviderResponse[];
  filtered: Array<{ response: ProviderResponse; reason: string }>;
}

const DEFAULT_MIN_LENGTH = 50;

/**
 * Refusal patterns anchored to the start of the response.
 * These catch AI refusal boilerplate while avoiding false positives
 * on responses that mention refusal-like words mid-sentence.
 */
const REFUSAL_PATTERNS: RegExp[] = [
  /^I cannot\b/i,
  /^I'm unable\b/i,
  /^I don't have access\b/i,
  /^I'm sorry,?\s*(?:but\s+)?I (?:cannot|can't|am unable)\b/i,
  /^As an AI\b/i,
  /^Unfortunately,?\s*I (?:cannot|can't|am unable)\b/i,
  /^I'm not able to\b/i,
];

function isRefusal(text: string): boolean {
  const trimmed = text.trim();
  return REFUSAL_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function filterJunkResponses(
  responses: ProviderResponse[],
  minLength: number = DEFAULT_MIN_LENGTH
): FilteredResponses {
  const valid: ProviderResponse[] = [];
  const filtered: Array<{ response: ProviderResponse; reason: string }> = [];

  for (const response of responses) {
    const text = response.response.trim();

    if (text.length < minLength) {
      filtered.push({
        response,
        reason: `Response too short (${text.length} chars, minimum ${minLength})`,
      });
      continue;
    }

    if (isRefusal(text)) {
      filtered.push({
        response,
        reason: "Response matched refusal pattern",
      });
      continue;
    }

    valid.push(response);
  }

  return { valid, filtered };
}
