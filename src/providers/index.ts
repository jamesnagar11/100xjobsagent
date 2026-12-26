import { providerMap } from "../lib/utils";
import type { Provider } from "../types/llm";

export function getProvider(name: string): Provider {
    const create = providerMap[name];

    if(!create) {
        throw new Error(`Provider ${name} not supportedd`);
    }

    return create();
}