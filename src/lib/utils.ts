import { KeyManager } from "../keyswitch/manager";
import { createOllama } from "../providers/ollama";
import { createOpenrouter } from "../providers/openrouter";
import type { Provider } from "../types/llm";

const API_KEYS = process.env.API_KEYS;
export const manager = new KeyManager(API_KEYS);

export const providerMap: Record<string, () => Provider> = {
    "openrouter": () => createOpenrouter("openrouter", "openrouter/free", "https://openrouter.ai/api/v1", manager),
    "ollama": () => createOllama("ollama", "not required", "qwen3:1.7b"),
}