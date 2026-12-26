import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { Message } from './types/llm';
import { runAgent, type AgentEvent } from './agent/loop';
import { getProvider } from './providers';
import { tools } from './tools';

const messages: Message[] = [];

async function runChat(): Promise<void> {

    const rl = readline.createInterface({ input, output });

    const providerName:string = await rl.question(':> enter the provider name (openrouter, ollama): ');
    const modelName:string = await rl.question(':> enter the model name: ');
    const maxTurns = Number(await rl.question(':> configure the number of turns: ')) || 5;
    const provider = getProvider(providerName);
    

    while(true) {

        const userMessage = (await rl.question(':> ')).trim();
        if (!userMessage) continue;

        userMessage.trim();

        if(userMessage.toLowerCase() === 'exit') break;
        
        messages.push({role: "user", content: userMessage});
                
        await runAgent({
            messages,
            provider,
            model: modelName,
            tools: tools,
            maxTurns: maxTurns,
            system: 'You are Terminal AI Agent. You have access to tools to perform any action as per the need and requirements of the user. Deeply reason with high thinking ability to perform the tasks described by the user. Parallely check what you have implemented is correct or not. Make sure everything you does passes all the checks including linting issues, valid syntax, successfully compilation of changes, etc. And if something fails then work again till it successfully resolves every issue before successfully handing off the task to the user. Make sure you plan every step and every step is measured and implemented correctly, and task is sufficiently done. Otherwise keep doing the task till it gets done by making tool calls to stay in recursive agentic loop. Good Luck!',
            onEvent: (event: AgentEvent) => {
                if(event.type === 'text') {
                    process.stdout.write(event.delta);
                }
                else if(event.type === 'tool_start') {
                    console.log(`Tool Called: ${event.call.name}\nArguments: ${JSON.stringify(event.call.args)}`);
                }
                else if(event.type === 'tool_end') {
                    console.log(`${event.isError ? "Tool Call Failed" : "Tool Call Success"}\n`);
                    console.log(`${event.result}\n`);
                }
                else if(event.type === 'turn_end') {
                    const { usage, stopReason } = event.message;
                    console.log(`\n--------------`);
                    console.log(`Stop Reason: ${stopReason}\n`);
                    console.log(`Input Tokens: ${usage.input}\n`);
                    console.log(`Output Tokens: ${usage.output}\n`);
                    console.log("--------------\n");
                }
            }
        })
        
        await new Promise<void>(resolve => setTimeout(resolve, 3000));
    }

    rl.close();
}

runChat();

// import ollama from 'ollama';

// console.log('sending');

// const res = await ollama.chat({
//     model: 'qwen3:1.7b',
//     messages: [{role: "system", content: "You are Terminal AI Agent.}"}, {role:  "user", content: "What is your name?"}],
//     think: false,
// });

// console.log('returned');

// console.log(`${res.message.content}`);