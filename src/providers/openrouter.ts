import type { ContentBlock, Message, Provider, StopReason, Usage } from "../types/llm";
import { OpenRouter } from "@openrouter/sdk";
import { OpenRouterError } from "@openrouter/sdk/models/errors";
import type { ChatRequest } from "@openrouter/sdk/models";
import type { KeyManager } from "../keyswitch/manager";
import type { Key } from "../types/keys";

const ONE_MINUTE_MS = 60_000;
const MAX_RETRY_AFTER_MS = 5 * 60_000;

type OpenRouterFailureReason =
    | "DAILY_FREE_QUOTA_EXHAUSTED"
    | "MINUTE_RATE_LIMITED"
    | "UPSTREAM_PROVIDER_RATE_LIMITED"
    | "INSUFFICIENT_CREDITS"
    | "AUTH_ERROR"
    | "UNKNOWN_ERROR";

interface OpenRouterPreviousError {
    code?: number;
    message?: string;
    provider_name?: string | null;
    raw?: string;
}

interface OpenRouterErrorEnvelope {
    code?: number;
    message?: string;
    metadata?: {
        headers?: Record<string, string | undefined>;
        limit_source?: string | null;
        provider_name?: string | null;
        previous_errors?: OpenRouterPreviousError[];
    } | null;
}

interface DiagnosedOpenRouterError {
    reason: OpenRouterFailureReason;
    resetAtMs?: number;
    provider?: string;
    rawMessage: string;
}

function getHeader(
    headers: Headers | Record<string, string | undefined> | undefined,
    name: string
): string | undefined {
    if (!headers) return undefined;
    if (headers instanceof Headers) {
        return headers.get(name) ?? undefined;
    }
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower && v !== undefined) return v;
    }
    return undefined;
}

function parseEnvelope(error: unknown): {
    code?: number;
    message: string;
    metadata: NonNullable<OpenRouterErrorEnvelope["metadata"]>;
    httpHeaders?: Headers;
} {
    const httpHeaders = error instanceof OpenRouterError ? error.headers : undefined;
    let bodyObj: OpenRouterErrorEnvelope | undefined;

    if (typeof error === "object" && error !== null) {
        if ("error" in error && typeof error.error === "object" && error.error !== null) {
            bodyObj = error.error as OpenRouterErrorEnvelope;
        } else if (error instanceof OpenRouterError && error.body) {
            try {
                const parsed = JSON.parse(error.body) as { error?: OpenRouterErrorEnvelope };
                if (parsed?.error && typeof parsed.error === "object") {
                    bodyObj = parsed.error;
                }
            } catch {
                // Non-JSON body; fall back to statusCode and message
            }
        }
    }

    const fallbackCode =
        error instanceof OpenRouterError
            ? error.statusCode
            : typeof error === "object" && error !== null
              ? "statusCode" in error && typeof error.statusCode === "number"
                  ? error.statusCode
                  : "status" in error && typeof error.status === "number"
                    ? error.status
                    : undefined
              : undefined;

    const code = typeof bodyObj?.code === "number" ? bodyObj.code : fallbackCode;
    const message =
        bodyObj?.message ??
        (error instanceof Error ? error.message : String(error));
    const metadata = bodyObj?.metadata ?? {};

    return { code, message, metadata, httpHeaders };
}

function parseResetAtMs(
    metadataHeaders: Record<string, string | undefined> | undefined,
    httpHeaders: Headers | undefined
): number | undefined {
    const rawReset =
        getHeader(metadataHeaders, "x-ratelimit-reset") ??
        getHeader(httpHeaders, "x-ratelimit-reset");
    if (rawReset) {
        const parsed = Number(rawReset);
        if (Number.isFinite(parsed) && parsed > Date.now()) {
            return parsed;
        }
    }

    const rawRetryAfter = getHeader(httpHeaders, "retry-after");
    if (rawRetryAfter) {
        const seconds = Number(rawRetryAfter);
        if (Number.isFinite(seconds) && seconds > 0) {
            return Date.now() + Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
        }
        const dateMs = Date.parse(rawRetryAfter);
        if (Number.isFinite(dateMs) && dateMs > Date.now()) {
            return Math.min(dateMs, Date.now() + MAX_RETRY_AFTER_MS);
        }
    }

    return undefined;
}

function diagnoseOpenRouterError(error: unknown): DiagnosedOpenRouterError {
    const { code, message, metadata, httpHeaders } = parseEnvelope(error);
    const text = message.toLowerCase();
    const limitSource = metadata.limit_source?.toLowerCase();
    const provider = metadata.provider_name ?? undefined;
    const resetAtMs = parseResetAtMs(metadata.headers, httpHeaders);

    if (code === 402) {
        return { reason: "INSUFFICIENT_CREDITS", resetAtMs, provider, rawMessage: message };
    }

    if (code === 429) {
        if (
            limitSource === "openrouter_free_tier_per_day" ||
            text.includes("free-models-per-day") ||
            text.includes("per-day") ||
            text.includes("per day") ||
            text.includes("daily")
        ) {
            return { reason: "DAILY_FREE_QUOTA_EXHAUSTED", resetAtMs, provider, rawMessage: message };
        }

        if (provider || text.includes("provider returned error")) {
            return { reason: "UPSTREAM_PROVIDER_RATE_LIMITED", resetAtMs, provider, rawMessage: message };
        }

        return { reason: "MINUTE_RATE_LIMITED", resetAtMs, provider, rawMessage: message };
    }

    // Meta-routers like openrouter/free return the LAST provider's error (e.g. 404/502/503)
    // and bury actual key rate-limit failures inside metadata.previous_errors.
    if (Array.isArray(metadata.previous_errors) && metadata.previous_errors.length > 0) {
        const hasDailyLimit = metadata.previous_errors.some(prev => {
            const msg = `${prev.message ?? ""} ${prev.raw ?? ""}`.toLowerCase();
            return (
                prev.code === 429 &&
                (msg.includes("free-models-per-day") ||
                    msg.includes("per-day") ||
                    msg.includes("per day") ||
                    msg.includes("daily"))
            );
        });
        if (hasDailyLimit) {
            return {
                reason: "DAILY_FREE_QUOTA_EXHAUSTED",
                resetAtMs,
                provider,
                rawMessage: message,
            };
        }

        const hasMinuteLimit = metadata.previous_errors.some(prev => {
            const msg = `${prev.message ?? ""} ${prev.raw ?? ""}`.toLowerCase();
            return prev.code === 429 && msg.includes("free-models-per-min");
        });
        if (hasMinuteLimit) {
            return {
                reason: "MINUTE_RATE_LIMITED",
                resetAtMs,
                provider,
                rawMessage: message,
            };
        }

        if (provider || text.includes("provider returned error")) {
            return {
                reason: "UPSTREAM_PROVIDER_RATE_LIMITED",
                resetAtMs,
                provider,
                rawMessage: message,
            };
        }
    }

    if (
        code === 401 ||
        (code === 403 &&
            (text.includes("limit") ||
                text.includes("credit") ||
                text.includes("quota") ||
                text.includes("disabled") ||
                text.includes("expired") ||
                text.includes("invalid")))
    ) {
        return { reason: "AUTH_ERROR", resetAtMs, provider, rawMessage: message };
    }

    if (
        text.includes("insufficient credits") ||
        text.includes("credit limit") ||
        text.includes("key limit exceeded")
    ) {
        return { reason: "INSUFFICIENT_CREDITS", resetAtMs, provider, rawMessage: message };
    }

    return { reason: "UNKNOWN_ERROR", resetAtMs, provider, rawMessage: message };
}

function handleKeyFailure(
    manager: KeyManager,
    key: Key,
    diagnosed: DiagnosedOpenRouterError
): boolean {
    if (diagnosed.reason === "MINUTE_RATE_LIMITED") {
        const rawCooldown = diagnosed.resetAtMs
            ? diagnosed.resetAtMs - Date.now()
            : ONE_MINUTE_MS;
        const cooldownMs = Math.max(1_000, Math.min(rawCooldown, MAX_RETRY_AFTER_MS));
        manager.markExhausted(key, cooldownMs);
        console.warn(
            `[openrouter] Key hit per-minute limit (429); cooling down for ${Math.round(cooldownMs / 1000)}s and rotating...`
        );
        return true;
    }

    if (
        diagnosed.reason === "DAILY_FREE_QUOTA_EXHAUSTED" ||
        diagnosed.reason === "INSUFFICIENT_CREDITS" ||
        diagnosed.reason === "AUTH_ERROR"
    ) {
        manager.markDailyExhausted(key, diagnosed.resetAtMs);
        console.warn(
            `[openrouter] Key unavailable (${diagnosed.reason}); marking exhausted and rotating...`
        );
        return true;
    }

    // Do not rotate/poison the key for upstream provider overload or non-key errors
    return false;
}


type OpenRouterMessageParam = NonNullable<ChatRequest['messages']>[number];

const toOpenRouter = (messages: Message[]): OpenRouterMessageParam[] => {
    return messages.map((m): OpenRouterMessageParam => {
        if(m.role === 'user') {
            return { role: 'user', content: m.content };
        }
        else if(m.role === 'assistant') {
            const text = m.content.filter((b) => b.type === "text").map((b) => b.text).join("");
            const calls = m.content.filter((b) => b.type === "toolCall");
            
            return {
                role: 'assistant',
                content: text,
                toolCalls: calls.length > 0 ? (
                    calls.map((c) => {
                        return {
                            id: c.id,
                            type: "function",
                            function: {
                                name: c.name,
                                arguments: JSON.stringify(c.args) as string
                            }
                        }
                    })
                ) : undefined
            }
        }
        // assuming it's a tool call
        return {
            role: "tool",
            toolCallId: m.toolCallId,
            content: m.content
        }
    });
}

export function createOpenrouter(
    name: string,
    defaultModel: string,
    baseURL: string,
    apiKeyOrManager: string | KeyManager,
): Provider {
    const keyManager = typeof apiKeyOrManager === "string" ? null : apiKeyOrManager;
    const clients = new Map<string, OpenRouter>();

    const getClient = (apiKey: string): OpenRouter => {
        let client = clients.get(apiKey);
        if (!client) {
            client = new OpenRouter({ apiKey });
            clients.set(apiKey, client);
        }
        return client;
    };

    return {
        name: name,
        defaultModel: defaultModel,
        stream: async function* ({ messages, model, system, tools = [] }) {
            const chats = toOpenRouter(messages);
            const requestPayload: ChatRequest = {
                model: model,
                messages: system ? [{ role: "system", content: system }, ...chats] : chats,
                stream: true,
                tools: tools.length > 0 ? (
                    tools.map((tool) => ({
                        type: "function" as const,
                        function: {
                            name: tool.name,
                            description: tool.description,
                            parameters: tool.parameters,
                        },
                    }))
                ) : undefined
            };

            const triedKeys = new Set<string>();
            let lastError: unknown;

            while (true) {
                const activeKey = keyManager ? await keyManager.getRollingKey() : null;
                const apiKey = activeKey ? activeKey.apikey : (apiKeyOrManager as string);

                if (triedKeys.has(apiKey)) {
                    throw lastError ?? new Error("All available OpenRouter API keys failed.");
                }
                triedKeys.add(apiKey);

                const client = getClient(apiKey);
                let yieldedOutput = false;

                try {
                    const stream = await client.chat.send({
                        chatRequest: requestPayload,
                    });

                    let text = "";
                    let usage: Usage = { input: 0, output: 0 };
                    let stopReason: StopReason = "stop";

                    const calls: { id: string; name: string; args: string }[] = [];

                    if (!(stream instanceof ReadableStream)) {
                        throw new Error("Expected streaming response from OpenRouter");
                    }

                    for await (const chunk of stream) {
                        if (
                            typeof chunk === "object" &&
                            chunk !== null &&
                            "error" in chunk &&
                            chunk.error
                        ) {
                            throw chunk;
                        }

                        const choice = chunk?.choices?.[0];
                        if (choice?.delta?.content) {
                            const content = choice.delta.content;
                            yieldedOutput = true;
                            yield ({ type: "text_delta", delta: content });

                            text += content;
                        }

                        for (const tc of choice?.delta?.toolCalls ?? []) {
                            const index = tc.index;

                            if (!calls[index]) {
                                calls[index] = {
                                    id: tc.id ?? "",
                                    name: tc?.function?.name ?? "",
                                    args: "",
                                };
                            }

                            if (tc?.id) {
                                calls[index].id = tc.id;
                            }

                            if (tc?.function?.name) {
                                calls[index].name = tc.function.name;
                            }

                            if (tc?.function?.arguments) {
                                calls[index].args += tc.function.arguments;
                            }
                        }

                        if (choice?.finishReason) {
                            if (choice.finishReason === "stop") {
                                stopReason = "stop";
                            }
                            if (choice.finishReason === "length") {
                                stopReason = "length";
                            }
                            if (choice.finishReason === "tool_calls") {
                                stopReason = "toolUse";
                            }
                        }

                        if (chunk?.usage) {
                            usage = {
                                input: chunk.usage.promptTokens ?? 0,
                                output: chunk.usage.completionTokens ?? 0,
                            };
                        }
                    }

                    if (keyManager && activeKey) {
                        keyManager.consumeKey(activeKey);
                    }

                    const content: ContentBlock[] = text ? [{ type: "text", text: text }] : [];

                    for (const c of calls) {
                        if (c) {
                            content.push({ type: "toolCall", id: c.id, name: c.name, args: c.args ? JSON.parse(c.args) : {} });
                        }
                    }

                    if (content.some(b => b.type === "toolCall")) stopReason = "toolUse";

                    yield ({
                        type: "done",
                        message: { role: "assistant", content, usage, stopReason }
                    });
                    return;
                } catch (error) {
                    const diagnosed = diagnoseOpenRouterError(error);

                    if (
                        keyManager &&
                        activeKey &&
                        handleKeyFailure(keyManager, activeKey, diagnosed)
                    ) {
                        lastError = error;

                        // Do not replay a stream that already emitted partial text
                        if (!yieldedOutput) {
                            continue;
                        }
                    }

                    throw error;
                }
            }
        }
    }
}