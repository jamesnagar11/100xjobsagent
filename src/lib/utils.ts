import { KeyManager } from "../keyswitch/manager";
import { createOllama } from "../providers/ollama";
import { createOpenrouter } from "../providers/openrouter";
import type { Provider } from "../types/llm";

function parseApiKeys(raw: string | string[] | undefined): string[] {
    if (!raw) return [];
    if (Array.isArray(raw)) {
        return raw.map(k => k.trim()).filter(Boolean);
    }

    const trimmed = raw.trim();
    if (!trimmed) return [];

    if (trimmed.startsWith("[")) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed
                    .filter((k): k is string => typeof k === "string")
                    .map(k => k.trim())
                    .filter(Boolean);
            }
        } catch {
            // Fall through to comma-separated parsing
        }
    }

    return trimmed
        .split(",")
        .map(k => k.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
}

const API_KEYS = parseApiKeys(process.env.API_KEYS);
export const manager = new KeyManager(API_KEYS);

export const providerMap: Record<string, () => Provider> = {
    "openrouter": () => createOpenrouter("openrouter", "openrouter/free", "https://openrouter.ai/api/v1", manager),
    "ollama": () => createOllama("ollama", "not required", "qwen3:1.7b"),
}