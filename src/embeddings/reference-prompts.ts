/**
 * Seed prompts for each taxonomy category.
 * Used to generate reference embeddings for the semantic router.
 * 10-15 prompts per category covering the range of tasks in each category.
 */
import type { TaskCategory } from "../config/taxonomy.js";

export const REFERENCE_PROMPTS: Record<TaskCategory, string[]> = {
  "quick-check": [
    "What is the capital of France?",
    "Convert 5 miles to kilometers",
    "Is this JSON valid?",
    "What does HTTP 403 mean?",
    "Summarize this paragraph in one sentence",
    "How many bytes in a megabyte?",
    "What's the difference between let and const?",
    "What port does PostgreSQL use by default?",
    "Is this email address format valid?",
    "What's the current LTS version of Node.js?",
    "Define the term 'idempotent'",
    "What does the 'async' keyword do?",
  ],

  "code-reasoning": [
    "Debug this Python function that's throwing a TypeError",
    "Refactor this class to use dependency injection",
    "Write a binary search algorithm in TypeScript",
    "Why is this SQL query slow?",
    "Review this pull request for performance issues",
    "Implement a rate limiter using the token bucket algorithm",
    "Fix this race condition in the async handler",
    "Optimize this recursive function with memoization",
    "Write unit tests for this authentication middleware",
    "Explain why this React component re-renders unnecessarily",
    "Convert this callback-based code to use async/await",
    "Find the memory leak in this Node.js server",
  ],

  "deep-research": [
    "Analyze this entire codebase and identify architectural patterns",
    "Synthesize these 12 research papers into a literature review",
    "Compare all major React state management libraries with examples",
    "Review these financial statements and identify trends",
    "Create a comprehensive competitive analysis of this market",
    "Analyze the complete API surface of this framework and document all endpoints",
    "Read through this 500-page specification and extract the key requirements",
    "Compare microservices vs monolith architecture with real-world case studies",
    "Analyze the full commit history of this repo and identify code quality trends",
    "Synthesize all available documentation for this legacy system",
    "Create a detailed technology landscape analysis for cloud providers",
    "Review and summarize all open issues in this GitHub repository",
  ],

  multimodal: [
    "What's in this screenshot?",
    "Describe the architecture shown in this diagram",
    "Extract the text from this scanned document",
    "What UI issues do you see in this mockup?",
    "Identify the components in this circuit diagram",
    "Compare these two wireframe designs",
    "Read the text in this photo of a whiteboard",
    "Analyze this graph and describe the trends",
    "What errors do you see in this terminal screenshot?",
    "Describe the layout of this web page screenshot",
    "Identify the fonts used in this design mockup",
    "Extract data from this chart image",
  ],

  creative: [
    "Brainstorm 10 names for a new productivity app",
    "Write marketing copy for an AI-powered code reviewer",
    "Draft a blog post about the future of developer tools",
    "Come up with a game mechanic for a resource management game",
    "Design a persona for our chatbot",
    "Write a compelling product description for this feature",
    "Generate tagline ideas for our startup",
    "Create a narrative arc for an onboarding tutorial",
    "Draft an email announcing our new feature to users",
    "Brainstorm unique visual themes for a dashboard",
    "Write a creative brief for a landing page redesign",
    "Come up with metaphors to explain our technology",
  ],

  audit: [
    "Review this code for security vulnerabilities",
    "Check this API for OWASP top 10 issues",
    "Audit this smart contract for reentrancy attacks",
    "Evaluate this policy document for bias",
    "Is this authentication flow secure?",
    "Check this configuration for security misconfigurations",
    "Review this data handling code for privacy compliance",
    "Audit this payment integration for PCI DSS compliance",
    "Check if this input validation is sufficient against injection attacks",
    "Review this access control implementation for privilege escalation",
    "Evaluate this encryption implementation for known weaknesses",
    "Assess this API rate limiting for abuse potential",
  ],
};
