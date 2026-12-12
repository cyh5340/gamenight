import { createLinqAdapter } from "@linqapp/chat-sdk-adapter";
import { createMemoryState } from "@chat-adapter/state-memory";
import { Chat } from "chat";

export const bot = new Chat({
  userName: process.env.BOT_USERNAME ?? "home",
  adapters: {
    linq: createLinqAdapter({
      apiKey: process.env.LINQ_API_KEY ?? "",
      signingSecret: process.env.LINQ_WEBHOOK_SECRET ?? "",
    }),
  },
  state: createMemoryState(),
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await thread.post(`Hello, ${message.author.fullName}! I'm listening to this thread.`);
});

bot.onSubscribedMessage(async (thread, message) => {
  await thread.post(`You said: ${message.text}`);
});
