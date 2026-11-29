import { describe, it, expect, vi } from "vitest";
import { GroqProvider } from "./adapter.js";
import { AIProviderError } from "@ai-copilot/ai-core";
import type { AIRequest } from "@ai-copilot/contracts";

describe("GroqProvider", () => {
  it("throws AUTHENTICATION_FAILED if no API key is provided", () => {
    delete process.env.GROQ_API_KEY;
    expect(() => new GroqProvider()).toThrow(AIProviderError);
  });

  it("initializes with valid API key and exposes Groq capabilities", async () => {
    const provider = new GroqProvider("gsk_mock_test_key_12345");
    expect(provider.id).toBe("groq");
    expect(provider.name).toContain("Groq");

    const capabilities = await provider.getCapabilities();
    expect(capabilities).toHaveLength(2);
    expect(capabilities[0]?.provider).toBe("groq");
    expect(capabilities[0]?.id).toBe("qwen/qwen3.8-27b");
  });

  it("handles generation error by wrapping into AIProviderError", async () => {
    const provider = new GroqProvider("gsk_mock_test_key_12345");
    const request: AIRequest = {
      task: "debug",
      question: "Off by one error in loop",
      code: "for (let i = 0; i <= arr.length; i++)",
    };

    // Deterministic mock without network latency
    // @ts-expect-error accessing private client for unit test assertion
    vi.spyOn(provider.client.chat.completions, "create").mockRejectedValue(
      new Error("Groq API rate limit or network error")
    );

    await expect(provider.generate(request)).rejects.toThrow(AIProviderError);
  });

  it("passes max_completion_tokens and reasoning_effort per policyMode and records reasoningTokens", async () => {
    const provider = new GroqProvider("gsk_mock_test_key_12345");
    // @ts-expect-error accessing private client for unit test assertion
    const createSpy = vi.spyOn(provider.client.chat.completions, "create").mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              question: "Fix ticket sorting",
              category: "debugging",
              assumptions: [],
              diagnosis: ["Uses in-place sort"],
              approach: ["Clone array first"],
              codeChanges: [],
              code: "const sorted = [...arr];",
              explanation: "Clone before sorting.",
              followUpQuestions: [],
              confidence: 0.7,
              limitations: [],
              tests: [],
              edgeCases: [],
            }),
          },
        },
      ],
      usage: {
        prompt_tokens: 320,
        completion_tokens: 480,
        completion_tokens_details: {
          reasoning_tokens: 210,
        },
      },
    } as any);

    const response = await provider.generate({
      task: "debug",
      question: "Fix ticket sorting",
      policyMode: "flawed_junior",
      context: [],
      responseStyle: "concise",
    });

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        max_completion_tokens: 700,
        reasoning_effort: "low",
      })
    );
    expect(response.usage?.inputTokens).toBe(320);
    expect(response.usage?.outputTokens).toBe(480);
    expect(response.usage?.reasoningTokens).toBe(210);
  });
});
