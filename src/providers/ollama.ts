import ollama from 'ollama'
import type { Message as OllamaMessage, Tool as OllamaTool } from  "ollama";
import type { Provider, Message, ToolCallBlock, Usage, StopReason, ContentBlock } from "../types/llm";

function toOllama(messages: Message[], system?: string): OllamaMessage[] {
    const result: OllamaMessage[] = system ? [{ role: "system", content: system }] : [];

    for (const m of messages) {
        switch (m.role) {
            case "user":
                result.push({ role: "user", content: m.content });
                break;

            case "assistant":
                result.push({
                    role: "assistant",
                    content: m.content.map(b => (b.type === "text" ? b.text : "")).join(""),
                    tool_calls: m.content
                        .filter((b): b is ToolCallBlock => b.type === "toolCall")
                        .map(b => ({ function: { name: b.name, arguments: b.args } })),
                });
                break;

            case "toolResult":
                result.push({
                    role: "tool",
                    tool_name: m.toolName,
                    content: m.isError ? `Error: ${m.content}` : m.content,
                });
                break;
        }
    }
    return result;
}

export function createOllama(
    name: string,
    baseURL: string,
    defaultModel: string,
): Provider {
    
    return {
        name: name,
        defaultModel: defaultModel,
        stream: async function* ({ messages, model, system, tools=[] }) {
            
            const chats = toOllama(messages, system);

            const stream = await ollama.chat({
                model: defaultModel,
                messages: chats,
                stream: true,
                tools: tools.length > 0 ? (
                    tools.map(t => ({
                        type: "function" as const,
                        function: {
                            name: t.name,
                            description: t.description,
                            parameters: t.parameters,
                        }
                    }))
                ): undefined
            });

            let inThinking = false;

            let text = "";
            let usage: Usage = {input: 0, output: 0};
            let stopReason: StopReason = "stop";

            const calls: ToolCallBlock[] = [];

            for await (const chunk of stream) {
                if(chunk.message.content) {
                    if(inThinking) inThinking = false;
                    const content= chunk.message.content;

                    yield({ type: "text_delta", delta: content });

                    text += content;
                }

                
                for(const tc of chunk.message.tool_calls ?? []) {
                    calls.push({
                        type: "toolCall",
                        id: crypto.randomUUID(),
                        name: tc?.function?.name ?? "",
                        args: tc?.function?.arguments ?? [],
                    })
                }

                if(chunk.done) {
                    usage.input = chunk.prompt_eval_count ?? 0;
                    usage.output = chunk.eval_count ?? 0;
                    if (chunk.done_reason === "length") stopReason = "length";
                }
            }

            if(calls.length && stopReason !== "length") stopReason = "toolUse";
            const content: ContentBlock[] = text ? [{type: "text", text}, ...calls] : calls;

            yield({ type: "done", message: { role: "assistant", content, usage, stopReason } });

            // if(!(stream instanceof ReadableStream)) {

            // }
            // else {
                
            // }

            
        }
    }
}