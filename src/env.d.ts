declare global {
  namespace NodeJS {
    interface ProcessEnv {
      API_KEYS: string[];
    }
  }
}

export {};
