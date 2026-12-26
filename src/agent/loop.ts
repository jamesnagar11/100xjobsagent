import type { AssistantMessage, Message, Provider, Tool, ToolCallBlock } from "../types/llm"

export type AgentEvent = 
    | { type: "text", delta: string }
    | { type: "tool_start", call: ToolCallBlock }
    | { type: "tool_end", call: ToolCallBlock, result: string, isError: boolean }
    | { type: "turn_end", message: AssistantMessage }
    | { type: "message", message: Message };

export type AgentOptions = {
    provider: Provider,
    model: string,
    system?: string,
    tools: Tool[],
    messages: Message[],
    maxTurns?: number,
    onEvent: (event: AgentEvent) => void
}

export async function runAgent(opts: AgentOptions): Promise<void> {
    const { messages, tools, provider, model, system, onEvent } = opts;
    const maxTurns = opts?.maxTurns ?? 5;

    const push = (message: Message) => {
        messages.push(message);
        
        onEvent({ type: "message", message });
    }

    for(let i = 0; i < maxTurns; i++) {

        let assistant: AssistantMessage | undefined;

        for await (const event of provider.stream({messages, model, system, tools})) {
            if(event.type === "text_delta") {
                onEvent({ type: "text", delta: event.delta});
            }
            else if(event.type === "done") {
                assistant = event.message;
            }
        }

        if(!assistant) {
            // later handle gracefully for bad LLM Harness or some edge cases where it can occur
            throw new Error("No  assistant message returned");
        }

        push(assistant);

        onEvent({ type: "turn_end", message: assistant })

        if(assistant.stopReason !== "toolUse") {
            // no agent loop required, but for long running tasks it's not the case so they will be implemented later
            return;
        }
        
        // tool use required

        for(const tc of assistant.content) {
            if(tc.type !== "toolCall") continue;

            onEvent({ type: "tool_start", call: tc });

            let result: string;
            let isError: boolean = false;

            try {
                const tool = tools.find(t => t.name === tc.name);
                if(!tool) {
                    // gracefully handle, but also throwing error will automatically let agent handle it
                    
                    throw new Error(`Tool ${tc.name} not found`);
                }

                result = await tool.execute(tc.args);
            } catch (error) {
                isError = true;
                result = `Error ${error instanceof Error ? error.message : String(error)}`
            }

            onEvent({ type: "tool_end", call: tc, result, isError });
            push({ role: "toolResult", content: result, isError, toolName: tc.name, toolCallId: tc.id });
        }

    }

    throw new Error(`Stopped after ${maxTurns} turns`);

    
}