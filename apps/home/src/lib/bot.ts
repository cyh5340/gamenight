import { createLinqAdapter } from "@linqapp/chat-sdk-adapter";
import { Chat, type Message, type Thread } from "chat";
import { HELP_TEXT, parseCommand, type Command } from "./commands";
import { config, FAKE_CHAT } from "./config";
import {
  cancelScheduled,
  ensureGroup,
  gameLink,
  getGroup,
  latestGameSlug,
  recordInbound,
  recordRsvp,
  scheduleGameNight,
  scoresText,
  setMuted,
  setOptedOut,
  startGameNow,
} from "./games";
import { sendOptOutConfirmation, sendText, sendTextAndLink } from "./messenger";
import { createSqliteState } from "./state-sqlite";
import { formatWhen, parseWhen } from "./when";

export const bot = new Chat({
  userName: process.env.BOT_USERNAME || "gamenight",
  adapters: {
    linq: createLinqAdapter({
      apiKey: config.linq.apiKey,
      signingSecret: config.linq.webhookSecret,
      ...(config.linq.baseURL ? { baseURL: config.linq.baseURL } : {}),
    }),
  },
  state: createSqliteState(),
});

/** Linq thread ids are always `linq:{chatId}` (Linq Chat SDK docs: Thread IDs). */
function chatIdOf(threadId: string): string {
  return threadId.replace(/^linq:/, "").replace(/^(group|dm):/, "");
}

interface LinqRawMessage {
  chat?: { health_status?: { status?: string } };
}

async function handle(thread: Thread, message: Message): Promise<void> {
  if (message.author.isMe) return;
  const chatId = chatIdOf(thread.id);
  ensureGroup(chatId, { isFake: FAKE_CHAT });
  recordInbound(chatId, message.author.userId);

  if (thread.isDM) {
    // 1:1 texts work too: any command runs as in a group; "play" alone starts a game;
    // anything else gets one short pointer.
    const dmCmd = parseCommand(message.text) ?? (/^(play|game|go)\b/i.test(message.text.trim()) ? parseCommand("/play") : null);
    if (dmCmd) return run(chatId, dmCmd);
    await sendText(chatId, "Hey! 🎄 Text /play and I'll build you a party game to play with friends. Add me to a group chat to play together.");
    return;
  }

  const cmd = parseCommand(message.text);
  // Linq marks the chat OPTED_OUT on the very message that says STOP, so let an opt-out
  // command run first (it sends the one allowed confirmation), then trust the flag.
  const health = (message.raw as LinqRawMessage | undefined)?.chat?.health_status?.status;
  if (health === "OPTED_OUT" && cmd?.type !== "optout") setOptedOut(chatId, true);
  if (!cmd) return;
  await run(chatId, cmd);
}

async function run(chatId: string, cmd: Command): Promise<void> {
  const group = getGroup(chatId);

  if (cmd.type === "optout") {
    const alreadyOut = !!group?.opted_out;
    setOptedOut(chatId, true);
    setMuted(chatId, true);
    // One confirmation only, and only for exact keywords (which Linq also blocks on).
    if (!alreadyOut && cmd.keyword) await sendOptOutConfirmation(chatId);
    else if (!alreadyOut) await sendText(chatId, "Got it, I'll stay quiet here. Type /play any time if you want games again.");
    return;
  }

  // Any explicit command is a clear request to hear from the bot again.
  if (group?.opted_out) setOptedOut(chatId, false);

  switch (cmd.type) {
    case "play":
      return startGameNow(chatId, cmd.idea);
    case "gamenight": {
      const at = parseWhen(cmd.when, Date.now(), config.defaultTimeZone);
      if (!at) {
        await sendText(chatId, `I couldn't tell when "${cmd.when}" is 🤔 Try /gamenight fri 9pm or /gamenight tomorrow 8.`);
        return;
      }
      if (at - Date.now() < 10 * 60_000) return startGameNow(chatId, null);
      return scheduleGameNight(chatId, at);
    }
    case "scores": {
      const slug = latestGameSlug(chatId);
      if (slug) await sendTextAndLink(chatId, scoresText(chatId), gameLink(slug));
      else await sendText(chatId, scoresText(chatId));
      return;
    }
    case "mute":
      setMuted(chatId, true);
      await sendText(chatId, "🔕 No more nudges. /play still works any time.");
      return;
    case "unmute":
      setMuted(chatId, false);
      await sendText(chatId, "🔔 Nudges back on. I'll only poke if it's been quiet for a while.");
      return;
    case "cancel":
      return cancelScheduled(chatId);
    case "help":
      await sendText(chatId, HELP_TEXT);
      return;
  }
}

// Group messages that aren't @-mentions arrive as "new messages"; route everything through one handler.
bot.onNewMessage(handle);
bot.onNewMention(handle);
bot.onSubscribedMessage(handle);
bot.onDirectMessage(handle);

// 👍 on the RSVP message = "I'm in". Linq `like` maps to Chat SDK `thumbs_up` (Linq Chat SDK docs).
bot.onReaction(["thumbs_up"], async (event) => {
  if (event.user.isMe) return;
  recordRsvp(event.messageId, event.user.userId, event.added);
});

export { formatWhen };
