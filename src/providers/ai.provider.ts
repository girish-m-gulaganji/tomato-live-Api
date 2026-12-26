import { env } from "../config/env";
import type { ToolDefinition } from "../modules/support/support.types";

export interface AiGenerateRequest {
  systemPrompt: string;
  userQuestion: string;
  tools: readonly ToolDefinition[];
  executeTool: (toolName: string) => Promise<unknown>;
  timeoutMs: number;
  maxIterations: number;
}

export interface AiProvider {
  readonly name: string;
  generateWithTools(request: AiGenerateRequest): Promise<string>;
}

interface OpenAiToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
}

interface OpenAiResponse {
  choices?: Array<{
    message?: {
      role?: "assistant";
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
}

class OpenAiProvider implements AiProvider {
  readonly name = "openai";

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {}

  async generateWithTools(request: AiGenerateRequest): Promise<string> {
    const messages: OpenAiMessage[] = [
      { role: "system", content: request.systemPrompt },
      { role: "user", content: request.userQuestion }
    ];

    const openAiTools = request.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
      }
    }));

    for (let iteration = 0; iteration < request.maxIterations; iteration += 1) {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          tools: openAiTools,
          tool_choice: "auto",
          temperature: 0.2
        }),
        signal: AbortSignal.timeout(request.timeoutMs)
      });

      if (!response.ok) {
        throw new Error(`AI provider returned HTTP ${response.status}`);
      }

      const data = (await response.json()) as OpenAiResponse;
      const assistantMessage = data.choices?.[0]?.message;
      if (!assistantMessage) {
        throw new Error("AI provider returned an empty response");
      }

      const toolCalls = assistantMessage.tool_calls;
      if (!toolCalls || toolCalls.length === 0) {
        const text = assistantMessage.content?.trim();
        if (!text) {
          throw new Error("AI provider returned no text content");
        }
        return text;
      }

      messages.push({
        role: "assistant",
        content: assistantMessage.content ?? null,
        tool_calls: toolCalls
      });

      for (const call of toolCalls) {
        const result = await request.executeTool(call.function.name);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result)
        });
      }
    }

    throw new Error("AI tool-calling iteration limit reached");
  }
}

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: { result: unknown } };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      role?: "model";
      parts?: GeminiPart[];
    };
  }>;
}

class GeminiProvider implements AiProvider {
  readonly name = "gemini";

  constructor(
    private readonly apiKey: string,
    private readonly model: string
  ) {}

  async generateWithTools(request: AiGenerateRequest): Promise<string> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model
    )}:generateContent`;

    const contents: GeminiContent[] = [
      { role: "user", parts: [{ text: request.userQuestion }] }
    ];

    const functionDeclarations = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }));

    for (let iteration = 0; iteration < request.maxIterations; iteration += 1) {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.systemPrompt }] },
          contents,
          tools: [{ functionDeclarations }],
          generationConfig: { temperature: 0.2 }
        }),
        signal: AbortSignal.timeout(request.timeoutMs)
      });

      if (!response.ok) {
        throw new Error(`AI provider returned HTTP ${response.status}`);
      }

      const data = (await response.json()) as GeminiResponse;
      const parts = data.candidates?.[0]?.content?.parts;
      if (!parts || parts.length === 0) {
        throw new Error("AI provider returned an empty response");
      }

      const functionCalls = parts.filter((part) => part.functionCall);
      if (functionCalls.length === 0) {
        const text = parts
          .map((part) => part.text ?? "")
          .join("")
          .trim();
        if (!text) {
          throw new Error("AI provider returned no text content");
        }
        return text;
      }

      contents.push({ role: "model", parts });

      const responseParts: GeminiPart[] = [];
      for (const part of functionCalls) {
        const fnName = part.functionCall?.name;
        if (!fnName) {
          continue;
        }
        const result = await request.executeTool(fnName);
        responseParts.push({
          functionResponse: {
            name: fnName,
            response: { result }
          }
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    throw new Error("AI tool-calling iteration limit reached");
  }
}

export function createAiProvider(): AiProvider | null {
  if (!env.AI_API_KEY || env.AI_PROVIDER === "none") {
    return null;
  }

  if (env.AI_PROVIDER === "openai") {
    return new OpenAiProvider(env.AI_API_KEY, env.AI_MODEL || "gpt-4o-mini");
  }

  if (env.AI_PROVIDER === "gemini") {
    return new GeminiProvider(env.AI_API_KEY, env.AI_MODEL || "gemini-2.0-flash");
  }

  return null;
}
