import { createOllama } from "../providers/ollama";
import { createOpenrouter } from "../providers/openrouter";
import type { Provider } from "../types";

export const providerMap: Record<string, () => Provider> = {
    "openrouter": () => createOpenrouter("openrouter", "openrouter/free", "https://openrouter.ai/api/v1", process.env.OPENROUTER_API_KEY!),
    "ollama": () => createOllama("ollama", "not required", "qwen3:1.7b"),
}