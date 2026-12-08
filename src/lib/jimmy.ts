import type { GenerationStats } from "./types";
import { FetchTimeoutError, fetchWithTimeout } from "./fetchWithTimeout";
import { CUSTOM_SYSTEM_PROMPT_MARKER } from "./prompts";

const CHATJIMMY_API_URL = process.env.CHATJIMMY_API_URL;
const CHATJIMMY_API_KEY = process.env.CHATJIMMY_API_KEY;
const CHATJIMMY_MODEL = process.env.CHATJIMMY_MODEL;
const CHATJIMMY_TIMEOUT_MS = 30_000;
const MAX_SYSTEM_PROMPT_CHARS = 16384;
const SOURCES_MARKER = "\nSources:\n";

export type ChatJimmyContentPart =
  | { type: "text"; text: string }
  | { type: "file"; name: string; content: string; size?: number };

export type ChatJimmyMessageContent = string | ChatJimmyContentPart[];

type ChatJimmyMessage = { role: string; content: ChatJimmyMessageContent };

export interface ChatJimmyAttachment {
  name: string;
  content: string;
  size?: number;
}

export interface ChatJimmyTool {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface ChatJimmyToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatJimmyCompletion {
  content: string;
  toolCalls: ChatJimmyToolCall[];
  finishReason?: string;
  usage?: ChatJimmyUsage;
  generationStats?: GenerationStats;
}

export interface ChatJimmyOptions {
  topK?: number;
  systemPrompt?: string;
  attachment?: ChatJimmyAttachment;
}

export interface ChatJimmyUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_processing_speed?: number;
  generation_speed?: number;
  time_to_first_token_ms?: number;
  total_generation_time_ms?: number;
  total_request_time_ms?: number;
  roundtrip_time_ms?: number;
}

export class ChatJimmyError extends Error {
  status: number;
  upstreamStatus?: number;
  responseBody: string;
  retryable: boolean;

  constructor({
    message,
    status,
    upstreamStatus,
    responseBody,
    retryable,
  }: {
    message: string;
    status: number;
    upstreamStatus?: number;
    responseBody: string;
    retryable: boolean;
  }) {
    super(message);
    this.name = "ChatJimmyError";
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.responseBody = responseBody;
    this.retryable = retryable;
  }
}

function parseChatJimmyErrorMessage(errorText: string): string {
  try {
    const parsed = JSON.parse(errorText) as {
      error?: { message?: unknown };
    };
    return typeof parsed.error?.message === "string"
      ? parsed.error.message
      : errorText;
  } catch {
    return errorText;
  }
}

function parseUpstreamStatus(message: string): number | undefined {
  const match = message.match(/upstream error\s+(\d+)/i);
  if (!match?.[1]) return undefined;
  const status = Number(match[1]);
  return Number.isFinite(status) ? status : undefined;
}

function compactSystemPrompt(text: string): string {
  if (text.length <= MAX_SYSTEM_PROMPT_CHARS) {
    return text;
  }

  const markerIndex = text.indexOf(SOURCES_MARKER);
  if (markerIndex === -1) {
    return text.slice(0, MAX_SYSTEM_PROMPT_CHARS).trimEnd();
  }

  const sourcesStart = markerIndex + SOURCES_MARKER.length;
  // The user's custom system prompt is appended after the sources. Keep it
  // out of the trimmable section so it is never dropped with the sources.
  const customIndex = text.indexOf(CUSTOM_SYSTEM_PROMPT_MARKER, sourcesStart);
  const sourcesEnd = customIndex === -1 ? text.length : customIndex;
  const suffix =
    customIndex === -1 ? "" : `\n\n${text.slice(customIndex).trim()}`;
  const prefix = text.slice(0, sourcesStart);
  const sources = text.slice(sourcesStart, sourcesEnd);
  const omission = "\n\n[Additional sources omitted to fit context.]";
  const budget = MAX_SYSTEM_PROMPT_CHARS - omission.length - suffix.length;

  if (prefix.length >= budget) {
    return text.slice(0, MAX_SYSTEM_PROMPT_CHARS).trimEnd();
  }

  let compacted = prefix;
  let omitted = false;
  for (const source of sources.split(/\n(?=\[\d+\]\s)/g)) {
    const trimmed = source.trim();
    if (!trimmed) continue;
    const next = `${compacted}${trimmed}\n\n`;
    // Skip an oversized source but keep trying the smaller ones after it.
    // Their [n] numbers stay unchanged, so citations still match the UI.
    if (next.length > budget) {
      omitted = true;
      continue;
    }
    compacted = next;
  }

  return `${compacted.trimEnd()}${omitted ? omission : ""}${suffix}`.trimEnd();
}

function prepareMessages(messages: ChatJimmyMessage[]): ChatJimmyMessage[] {
  const systemPrompt = messages
    .filter((message) => message.role === "system")
    .map((message) =>
      typeof message.content === "string" ? message.content : ""
    )
    .join("\n")
    .trim();

  const chatMessages = messages.filter((message) => message.role !== "system");

  if (!systemPrompt) {
    return chatMessages;
  }

  return [
    {
      role: "system",
      content: compactSystemPrompt(systemPrompt),
    },
    ...chatMessages,
  ];
}

function parseToolArguments(value: unknown): Record<string, unknown> {
  if (!value) return {};

  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  }

  if (typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function normalizeChatJimmyUsage(value: unknown): ChatJimmyUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const usage = value as Record<string, unknown>;
  const normalized: ChatJimmyUsage = {
    prompt_tokens: readFiniteNumber(usage.prompt_tokens),
    completion_tokens: readFiniteNumber(usage.completion_tokens),
    total_tokens: readFiniteNumber(usage.total_tokens),
    prompt_processing_speed: readFiniteNumber(usage.prompt_processing_speed),
    generation_speed: readFiniteNumber(usage.generation_speed),
    time_to_first_token_ms: readFiniteNumber(usage.time_to_first_token_ms),
    total_generation_time_ms: readFiniteNumber(usage.total_generation_time_ms),
    total_request_time_ms: readFiniteNumber(usage.total_request_time_ms),
    roundtrip_time_ms: readFiniteNumber(usage.roundtrip_time_ms),
  };

  return Object.values(normalized).some((field) => field !== undefined)
    ? normalized
    : undefined;
}

export function buildChatJimmyGenerationStats(
  usage?: ChatJimmyUsage
): GenerationStats | undefined {
  const decodeTokens = usage?.completion_tokens;
  const decodeRate = usage?.generation_speed;

  if (
    typeof decodeTokens !== "number" ||
    typeof decodeRate !== "number" ||
    decodeTokens <= 0 ||
    decodeRate <= 0
  ) {
    return undefined;
  }

  return {
    provider: "chatjimmy",
    decodeTokens,
    decodeRate,
    decodeTimeSeconds: decodeTokens / decodeRate,
    promptTokens: usage?.prompt_tokens,
    totalTokens: usage?.total_tokens,
  };
}

async function requestChatJimmy(
  messages: ChatJimmyMessage[],
  tools?: ChatJimmyTool[],
  options?: ChatJimmyOptions
): Promise<ChatJimmyCompletion> {
  if (!CHATJIMMY_API_URL || !CHATJIMMY_API_KEY || !CHATJIMMY_MODEL) {
    throw new Error(
      "Missing ChatJimmy env vars: CHATJIMMY_API_URL, CHATJIMMY_API_KEY, CHATJIMMY_MODEL"
    );
  }

  const preparedMessages = prepareMessages(messages);

  let response: Response;
  try {
    response = await fetchWithTimeout(
      CHATJIMMY_API_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CHATJIMMY_API_KEY}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          model: CHATJIMMY_MODEL,
          messages: preparedMessages,
          stream: false,
          ...(options?.topK != null ? { top_k: options.topK } : {}),
          ...(options?.systemPrompt ? { chatOptions: { systemPrompt: options.systemPrompt } } : {}),
          ...(options?.attachment ? { attachment: options.attachment } : {}),
          ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        }),
      },
      CHATJIMMY_TIMEOUT_MS,
      "ChatJimmy"
    );
  } catch (error) {
    if (error instanceof FetchTimeoutError) {
      throw new ChatJimmyError({
        message: "ChatJimmy took too long to respond. Please try again in a moment.",
        status: 504,
        responseBody: "",
        retryable: true,
      });
    }
    throw error;
  }

  if (!response.ok) {
    const errorText = await response.text();
    const upstreamMessage = parseChatJimmyErrorMessage(errorText);
    const upstreamStatus = parseUpstreamStatus(upstreamMessage);
    const effectiveStatus = upstreamStatus ?? response.status;
    const retryable =
      effectiveStatus === 429 ||
      /too many requests|server is busy/i.test(upstreamMessage);
    // A firewall block returns an HTML page; show a clear key error instead.
    const authFailed = response.status === 401 || response.status === 403;
    const message = authFailed
      ? "ChatJimmy rejected the API key. Check CHATJIMMY_API_KEY."
      : retryable
        ? "ChatJimmy is busy right now. Please try again in a moment."
        : `ChatJimmy error ${response.status}: ${upstreamMessage}`;

    throw new ChatJimmyError({
      message,
      status: response.status,
      upstreamStatus,
      responseBody: errorText,
      retryable,
    });
  }

  const data = await response.json();
  const usage = normalizeChatJimmyUsage(data?.usage);
  const choice = data?.choices?.[0];
  const message = choice?.message || {};
  const content = typeof message.content === "string" ? message.content : "";
  const toolCalls = Array.isArray(message.tool_calls)
    ? message.tool_calls
        .map((toolCall: Record<string, unknown>, index: number) => {
          const fn = toolCall.function as
            | { name?: string; arguments?: unknown }
            | undefined;
          const name =
            typeof fn?.name === "string"
              ? fn.name
              : typeof toolCall.name === "string"
                ? toolCall.name
                : "";

          if (!name) return null;

          return {
            id:
              typeof toolCall.id === "string"
                ? toolCall.id
                : `tool-${index}`,
            name,
            arguments: parseToolArguments(fn?.arguments ?? toolCall.arguments),
          };
        })
        .filter((toolCall: ChatJimmyToolCall | null): toolCall is ChatJimmyToolCall =>
          Boolean(toolCall)
        )
    : [];

  if (!content && toolCalls.length === 0) {
    throw new Error("ChatJimmy returned an empty response");
  }

  return {
    content: content.trim(),
    toolCalls,
    finishReason:
      typeof choice?.finish_reason === "string"
        ? choice.finish_reason
        : undefined,
    usage,
    generationStats: buildChatJimmyGenerationStats(usage),
  };
}

export async function chatJimmyCompletion(
  messages: ChatJimmyMessage[],
  options?: ChatJimmyOptions
): Promise<ChatJimmyCompletion> {
  return requestChatJimmy(messages, undefined, options);
}

export async function chatJimmyWithTools(
  messages: ChatJimmyMessage[],
  tools: ChatJimmyTool[],
  options?: ChatJimmyOptions
): Promise<ChatJimmyCompletion> {
  return requestChatJimmy(messages, tools, options);
}

export async function chatJimmy(
  messages: ChatJimmyMessage[],
  options?: ChatJimmyOptions
): Promise<string> {
  const completion = await requestChatJimmy(messages, undefined, options);
  return completion.content;
}
