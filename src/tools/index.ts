import type { Tool } from "../types/llm";
import { bashTool } from "./bash";
import { readTool } from "./read";

export const tools: Tool[] = [
    readTool,
    bashTool,
]