import { WorkflowEntrypoint, WorkflowStep, WorkflowEvent } from "cloudflare:workers";
import {
  CLASSIFY_SYSTEM_PROMPT,
  ANALYZE_SYSTEM_PROMPT,
  RECOMMEND_SYSTEM_PROMPT,
} from "./prompts";

export interface WorkflowParams {
  userMessage: string;
  conversationHistory: Array<{ role: "user" | "assistant"; content: string }>;
}

export interface WorkflowResult {
  recommendation: string;
  profile: {
    contentType: string;
    monetization: string;
    sensitivityScore: number;
    summary: string;
  };
}

function extractText(response: unknown): string {
  // Workers AI can return { response: string } or the string directly
  if (typeof response === "string") return response;
  if (response && typeof response === "object") {
    const r = response as Record<string, unknown>;
    if (typeof r["response"] === "string") return r["response"];
    // Fallback: stringify the whole thing and try to extract JSON from it
    return JSON.stringify(response);
  }
  throw new Error("Unexpected Workers AI response shape: " + JSON.stringify(response));
}

function extractJson<T>(response: unknown): T {
  const text = extractText(response);
  // Strip markdown code fences if present
  const cleaned = text.replace(/```(?:json)?\n?/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("No JSON object found in LLM response: " + text.slice(0, 200));
  return JSON.parse(match[0]) as T;
}

export class CrawlAnalysisWorkflow extends WorkflowEntrypoint<Env, WorkflowParams> {
  async run(event: WorkflowEvent<WorkflowParams>, step: WorkflowStep): Promise<WorkflowResult> {
    const { userMessage, conversationHistory } = event.payload;

    // Step 1: Classify content type and monetization model
    const profile = await step.do("classifyContent", async () => {
      // Build context from conversation history for better classification
      const historyContext = conversationHistory
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content}`)
        .join("\n");

      const prompt = historyContext
        ? `Previous conversation:\n${historyContext}\n\nLatest user message: ${userMessage}`
        : userMessage;

      const response = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          { role: "system", content: CLASSIFY_SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        max_tokens: 300,
      });

      const raw = extractJson<Record<string, unknown>>(response);
      // Normalize camelCase/snake_case variations the LLM might use
      const get = (...keys: string[]) => keys.map(k => raw[k]).find(v => v !== undefined);
      return {
        contentType: (get("contentType", "content_type", "type") as string) ?? "other",
        monetization: (get("monetization", "monetization_model", "revenue_model") as string) ?? "unknown",
        sensitivityScore: (get("sensitivityScore", "sensitivity_score", "sensitivity") as number) ?? 5,
        summary: (get("summary", "description", "site_summary") as string) ?? "Website with content.",
      };
    });

    // Step 2: Analyze crawler impact based on profile
    const impact = await step.do("analyzeCrawlerImpact", async () => {
      const profileContext = `Website profile:
- Content type: ${profile.contentType}
- Monetization: ${profile.monetization}
- Sensitivity score: ${profile.sensitivityScore}/10
- Summary: ${profile.summary}

User description: ${userMessage}`;

      const response = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          { role: "system", content: ANALYZE_SYSTEM_PROMPT },
          { role: "user", content: profileContext },
        ],
        max_tokens: 400,
      });

      const raw = extractJson<Record<string, { impactScore?: number; impact_score?: number; reasoning?: string }>>(response);
      // Normalize field names — LLMs sometimes vary these
      const normalize = (key: string) => {
        const found = Object.keys(raw).find(k => k.toLowerCase().includes(key));
        const val = found ? raw[found] : {};
        return {
          impactScore: val.impactScore ?? val.impact_score ?? 5,
          reasoning: val.reasoning ?? "No reasoning provided.",
        };
      };
      return {
        training: normalize("train"),
        search_inference: normalize("search"),
        undeclared: normalize("undeclar"),
      };
    });

    // Step 3: Generate policy recommendation
    const recommendation = await step.do("generateRecommendation", async () => {
      const context = `Website profile:
- Content type: ${profile.contentType}
- Monetization: ${profile.monetization}
- Sensitivity score: ${profile.sensitivityScore}/10
- Summary: ${profile.summary}

Crawler impact analysis:
- Training crawlers: impact score ${impact.training.impactScore}/10 — ${impact.training.reasoning}
- Search/inference crawlers: impact score ${impact.search_inference.impactScore}/10 — ${impact.search_inference.reasoning}
- Undeclared crawlers: impact score ${impact.undeclared.impactScore}/10 — ${impact.undeclared.reasoning}

User's original description: ${userMessage}`;

      const historyMessages = conversationHistory.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

      const response = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          { role: "system", content: RECOMMEND_SYSTEM_PROMPT },
          ...historyMessages,
          { role: "user", content: context },
        ],
        max_tokens: 600,
      });

      return extractText(response);
    });

    return { recommendation, profile };
  }
}
