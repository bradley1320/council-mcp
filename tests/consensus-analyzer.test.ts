import { describe, it, expect } from "vitest";
import { ConsensusAnalyzer } from "../src/consensus-analyzer.js";
import { ProviderResponse } from "../src/providers/provider.js";

function makeResponse(provider: string, response: string): ProviderResponse {
  return {
    provider,
    response,
    latencyMs: 100,
    status: "success",
  };
}

describe("ConsensusAnalyzer", () => {
  const analyzer = new ConsensusAnalyzer();

  describe("empty and single-provider cases", () => {
    it("should return empty results for empty input", () => {
      const result = analyzer.analyze([]);
      expect(result.consensus).toEqual([]);
      expect(result.disagreements).toEqual([]);
      expect(result.recommendations).toEqual([]);
    });

    it("should return individual recommendations for single provider", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Use input validation to prevent injection attacks.\nAdd rate limiting to the API endpoints."),
      ]);

      expect(result.consensus).toEqual([]);
      expect(result.disagreements).toEqual([]);
      expect(result.recommendations.length).toBeGreaterThan(0);
      expect(result.recommendations[0]!.provider).toBe("gemini");
    });
  });

  // "consensus" here means shared wording, which is all the analyzer measures.
  describe("word-overlap grouping", () => {
    it("groups sentences from two providers that share key words", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "You should add input validation to prevent SQL injection attacks."),
        makeResponse("grok", "Input validation is critical for preventing SQL injection vulnerabilities."),
      ]);

      expect(result.consensus.length).toBeGreaterThan(0);
      // At least one consensus point should mention input validation
      const hasValidation = result.consensus.some(
        (c) => c.toLowerCase().includes("input") && c.toLowerCase().includes("validation")
      );
      expect(hasValidation).toBe(true);
    });

    it("groups overlapping sentences across three providers", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Add error handling for the database connection failures."),
        makeResponse("grok", "Error handling for database connection should be implemented."),
        makeResponse("deepseek", "Implement proper error handling when the database connection fails."),
      ]);

      expect(result.consensus.length).toBeGreaterThan(0);
    });

    it("does not group sentences with no shared key words", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Use TypeScript for type safety in the project."),
        makeResponse("grok", "Deploy the application using Docker containers on Kubernetes."),
      ]);

      // These are unrelated, should be individual recommendations
      expect(result.consensus).toHaveLength(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });
  });

  describe("negation-difference grouping", () => {
    it("files overlapping sentences that differ in negation words as disagreements", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Run the database migrations before deploying the new release."),
        makeResponse("grok", "Never run the database migrations before deploying the new release."),
      ]);

      expect(result.disagreements).toHaveLength(1);
      expect(result.consensus).toHaveLength(0);
    });
  });

  // What the README and tool descriptions promise is exactly this much, and
  // no more. These pin the limits so nobody re-describes the output as
  // "agreement" without changing the method first.
  describe("documented limits: wording, not meaning", () => {
    it("files opposite advice that shares wording under consensus", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Hash passwords with bcrypt before storing them."),
        makeResponse("grok", "Hash passwords with MD5 before storing them."),
      ]);

      expect(result.consensus).toHaveLength(1);
      expect(result.disagreements).toHaveLength(0);
    });

    it("files the same advice plus a 'but' clause under disagreements", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Store session tokens in HttpOnly cookies."),
        makeResponse("grok", "Store session tokens in HttpOnly cookies, but rotate them on login."),
      ]);

      expect(result.disagreements).toHaveLength(1);
      expect(result.consensus).toHaveLength(0);
    });

    it("misses a real contradiction phrased in different words", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "You should definitely use a SQL database for this relational data model."),
        makeResponse("grok", "You should not use a SQL database for this. Avoid relational databases and use NoSQL instead."),
      ]);

      expect(result.disagreements).toHaveLength(0);
      expect(result.consensus).toHaveLength(0);
      expect(result.recommendations.length).toBeGreaterThan(0);
    });
  });

  describe("theme extraction", () => {
    it("should extract points from markdown-formatted responses", () => {
      const response = makeResponse(
        "gemini",
        `## Security Issues

- **SQL Injection**: The query builder does not sanitize user input properly.
- **XSS Vulnerability**: The template rendering does not escape HTML output.

## Performance

- Consider adding database connection pooling for better throughput.
- The N+1 query pattern in the user listing should be fixed.`
      );

      const points = analyzer.extractPoints(response);
      expect(points.length).toBeGreaterThanOrEqual(3);
    });

    it("should extract points from bullet-list responses", () => {
      const response = makeResponse(
        "grok",
        `1. Add rate limiting to the authentication endpoints
2. Use bcrypt instead of md5 for password hashing
3. Implement CSRF token validation for all form submissions`
      );

      const points = analyzer.extractPoints(response);
      expect(points.length).toBeGreaterThanOrEqual(3);
    });

    it("should handle plain paragraph responses", () => {
      const response = makeResponse(
        "deepseek",
        "The authentication system needs significant improvements. First, passwords should be hashed with bcrypt. Second, add multi-factor authentication support. Third, implement session timeout handling."
      );

      const points = analyzer.extractPoints(response);
      expect(points.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("output structure", () => {
    it("should produce correctly structured output", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Add input validation for all API endpoints to prevent injection."),
        makeResponse("grok", "Input validation should be added to API endpoints against injection attacks."),
        makeResponse("deepseek", "Use Docker containers for consistent deployment environments."),
      ]);

      // Check structure of consensus items
      for (const item of result.consensus) {
        expect(typeof item).toBe("string");
        expect(item.length).toBeGreaterThan(0);
      }

      // Check structure of disagreement items
      for (const item of result.disagreements) {
        expect(typeof item.topic).toBe("string");
        expect(typeof item.positions).toBe("object");
      }

      // Check structure of recommendations
      for (const item of result.recommendations) {
        expect(typeof item.provider).toBe("string");
        expect(typeof item.recommendation).toBe("string");
      }
    });
  });

  describe("deduplication", () => {
    it("should not produce duplicate consensus points", () => {
      const result = analyzer.analyze([
        makeResponse("gemini", "Add input validation for API endpoints.\nAdd input validation to prevent injection."),
        makeResponse("grok", "Input validation should be added for all API endpoints.\nValidate input on API endpoints to prevent attacks."),
      ]);

      // Even if multiple points match, consensus should be deduplicated
      const unique = new Set(result.consensus);
      expect(result.consensus.length).toBe(unique.size);
    });
  });

  describe("realistic multi-provider responses", () => {
    it("should produce useful results from realistic review responses", () => {
      const result = analyzer.analyze([
        makeResponse(
          "gemini",
          `The code has several issues:
1. No input validation on the user registration endpoint - could allow injection attacks
2. The password is stored in plain text - use bcrypt for hashing
3. The error messages expose internal stack traces to the client
4. Consider adding rate limiting to prevent brute force attacks`
        ),
        makeResponse(
          "grok",
          `Here are my concerns:
- The registration endpoint lacks input validation which opens injection vulnerabilities
- Passwords must be hashed, never stored in plain text. Use bcrypt or argon2
- API error responses should not include stack traces or internal details
- The database queries use string concatenation instead of parameterized queries`
        ),
        makeResponse(
          "deepseek",
          `Review findings:
* Input validation is missing on the registration endpoint, creating injection risks
* Plain text password storage is a critical security flaw - hash with bcrypt
* Stack traces in error responses leak implementation details
* Add logging and monitoring for failed authentication attempts`
        ),
      ]);

      // Should find consensus on input validation, password hashing, error messages
      expect(result.consensus.length).toBeGreaterThanOrEqual(1);

      // All responses had unique points that others didn't mention
      expect(result.recommendations.length).toBeGreaterThanOrEqual(0);

      // The total findings should cover the main points
      const allFindings = [
        ...result.consensus,
        ...result.recommendations.map((r) => r.recommendation),
      ];
      expect(allFindings.length).toBeGreaterThan(0);
    });
  });
});
