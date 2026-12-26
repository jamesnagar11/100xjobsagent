import type { Key, KeyUsageStatus, OpenRouterKeyResponse } from "../types/keys";

const NO_KEYS_MESSAGE =
    "No healthy API keys available. Please switch to Ollama to keep using the agent with local LLMs.";

export class KeyManager {
    private keys: Key[] = [];
    private selectedKeyIndex = -1;
    private blockedUntil = new Map<string, number>();
    private ready: Promise<void>;

    constructor(keysList: string[]) {
        this.ready = this.configureList(keysList);
    }

    public getNumOfKeys(): number {
        return this.keys.length;
    }

    public getKeysList(): Key[] {
        return this.keys;
    }

    public getKeyByIndex(index: number): Key | undefined {
        return this.keys[index];
    }

    public getKeyByName(name: string): Key | undefined {
        return this.keys.find(key => key.apikey === name);
    }

    public getKeyIndexByName(name: string): number {
        return this.keys.findIndex(key => key.apikey === name);
    }

    public getKeyByIndexOrName(indexOrName: number | string): Key | undefined {
        return typeof indexOrName === "number"
            ? this.getKeyByIndex(indexOrName)
            : this.getKeyByName(indexOrName);
    }

    private async checkUsage(apiKey: string): Promise<KeyUsageStatus> {
        const response = await fetch("https://openrouter.ai/api/v1/key", {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(10_000),
        });

        if (response.status === 429) throw new Error("Too many requests");
        if (!response.ok) throw new Error(`Key check failed: ${response.status}`);

        const { data } = (await response.json()) as OpenRouterKeyResponse;

        return {
            isFreeTier: data.is_free_tier,
            freeRequests: {
                used: data.free_model_daily_requests?.used ?? 0,
                remaining: data.free_model_daily_requests?.remaining ?? null,
                limit: data.free_model_daily_requests?.limit ?? null,
            },
        };
    }

    // Retries only on rate limits; other errors are thrown immediately
    private async fetchKey(apiKey: string): Promise<Key> {
        for (let attempt = 1; ; attempt++) {
            try {
                const usageStatus = await this.checkUsage(apiKey);
                return {
                    apikey: apiKey,
                    cap: usageStatus.isFreeTier ? 50 : 1000,
                    lastChecked: new Date(),
                    usageStatus,
                };
            } catch (error) {
                const rateLimited =
                    error instanceof Error && error.message === "Too many requests";
                if (!rateLimited || attempt === 3) throw error;
                await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
            }
        }
    }

    // Stored for a key that could not be checked, so it can be retried later
    private unavailableKey(apiKey: string): Key {
        return {
            apikey: apiKey,
            cap: 0,
            lastChecked: new Date(),
            usageStatus: {
                isFreeTier: false,
                freeRequests: { used: 0, remaining: null, limit: null },
            },
        };
    }

    private async configureList(keysList: string[]): Promise<void> {
        for (const apiKey of keysList) {
            try {
                this.keys.push(await this.fetchKey(apiKey));
            } catch {
                this.keys.push(this.unavailableKey(apiKey));
            }
        }
        this.selectedKeyIndex = this.getFirstAvailableIndex();
    }

    public async reConfigureKey(index: number): Promise<boolean> {
        const key = this.keys[index];
        if (!key) return false;

        try {
            this.keys[index] = await this.fetchKey(key.apikey);
            return true;
        } catch {
            return false;
        }
    }

    public async reConfigureList(): Promise<void> {
        await this.ready;
        for (let i = 0; i < this.keys.length; i++) {
            await this.reConfigureKey(i);
        }
    }

    private isHealthy(key: Key): boolean {
        if ((this.blockedUntil.get(key.apikey) ?? 0) > Date.now()) return false;

        const startOfToday = new Date();
        startOfToday.setUTCHours(0, 0, 0, 0);

        const { used, remaining, limit } = key.usageStatus.freeRequests;

        return (
            key.cap > 0 &&
            key.lastChecked >= startOfToday &&
            used < (limit ?? 0) &&
            (remaining ?? 0) > 0
        );
    }

    private getFirstAvailableIndex(): number {
        return this.keys.findIndex(key => this.isHealthy(key));
    }

    public async getRollingKey(): Promise<Key> {
        await this.ready;

        // 1. Stay on the current key while it works
        const current = this.keys[this.selectedKeyIndex];
        if (current && this.isHealthy(current)) return current;

        // 2. Switch to another key using cached data
        const index = this.getFirstAvailableIndex();
        const available = this.keys[index];
        if (available) {
            this.selectedKeyIndex = index;
            return available;
        }

        // 3. Refresh keys: first those last checked before today, then the rest
        const startOfToday = new Date();
        startOfToday.setUTCHours(0, 0, 0, 0);

        // Split before refreshing, because refreshing changes lastChecked
        const stale: number[] = [];
        const fresh: number[] = [];
        this.keys.forEach((key, i) => {
            (key.lastChecked < startOfToday ? stale : fresh).push(i);
        });

        for (const i of [...stale, ...fresh]) {
            if (!(await this.reConfigureKey(i))) continue;

            const key = this.keys[i];
            if (key && this.isHealthy(key)) {
                this.selectedKeyIndex = i;
                return key;
            }
        }

        this.selectedKeyIndex = -1;
        throw new Error(NO_KEYS_MESSAGE);
    }

    public consumeKey(key: Key, amount: number = 1): void {
        const storedKey = this.getKeyByName(key.apikey);
        if (!storedKey) return;

        const requests = storedKey.usageStatus.freeRequests;
        requests.used += amount;

        if (requests.remaining !== null) {
            requests.remaining = Math.max(0, requests.remaining - amount);
        }
    }

    // Call this when a chat request returns 429 or a key limit error
    public markExhausted(key: Key, cooldownMs: number = 60_000): void {
        this.blockedUntil.set(key.apikey, Date.now() + cooldownMs);
    }

    // Call this when a key hits its daily request limit or runs out of credits
    // despite stale cached usage data
    public markDailyExhausted(key: Key, resetAtMs?: number): void {
        const now = new Date();
        let targetResetMs = resetAtMs;

        if (!targetResetMs || !Number.isFinite(targetResetMs) || targetResetMs <= now.getTime()) {
            const nextUtcMidnight = new Date(now);
            nextUtcMidnight.setUTCHours(24, 0, 0, 0);
            targetResetMs = nextUtcMidnight.getTime();
        }

        const cooldownMs = Math.max(60_000, targetResetMs - now.getTime());
        this.blockedUntil.set(key.apikey, now.getTime() + cooldownMs);

        const storedKey = this.getKeyByName(key.apikey);
        if (!storedKey) return;

        const requests = storedKey.usageStatus.freeRequests;
        requests.remaining = 0;
        if (requests.limit !== null) {
            requests.used = Math.max(requests.used, requests.limit);
        }
    }
}