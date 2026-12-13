import { createLinqAdapter } from "@linqapp/chat-sdk-adapter";
import { Chat, type Message, type MessageContext, type Thread } from "chat";
import { HELP_TEXT, parseBareNumber, parseCommand, type Command } from "./commands";
import { forgetSavedGame, MENU_WINDOW_MS, savedGamesText } from "./saved-games";
import { cancelParty, goParty, isActiveCode, joinParty, normalizeCode, openParty, startGroupFromDm } from "./group-starts";
import { config, FAKE_CHAT } from "./config";
import {
  cancelScheduled,
  ensureGroup,
  gameLink,
  getGroup,
  latestGameSlug,
  playSavedGame,
  recordInbound,
  recordRsvp,
  scheduleGameNight,
  scoresText,
  setMuted,
  setOptedOut,
  creditsReply,
  startGameNow,
  stopActiveGame,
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
  // Default 'drop' discards messages that arrive while a handler runs (e.g. /stop right
  // after /play). Queue them instead; handleAll replays the skipped ones in order.
  concurrency: { strategy: "queue", maxQueueSize: 20 },
});

/** Linq thread ids are always `linq:{chatId}` (Linq Chat SDK docs: Thread IDs). */
function chatIdOf(threadId: string): string {
  return threadId.replace(/^linq:/, "").replace(/^(group|dm):/, "");
}

interface LinqRawMessage {
  chat?: { health_status?: { status?: string } };
}

/** Runs every message that arrived while the thread was busy, oldest first, then the latest. */
async function handleAll(thread: Thread, message: Message, context?: MessageContext): Promise<void> {
  for (const m of [...(context?.skipped ?? []), message]) await handle(thread, m);
}

async function handle(thread: Thread, message: Message): Promise<void> {
  if (message.author.isMe) return;
  const chatId = chatIdOf(thread.id);
  ensureGroup(chatId, { isFake: FAKE_CHAT });
  recordInbound(chatId, message.author.userId);

  if (thread.isDM) {
    // 1:1 texts work too: any command runs as in a group; "play" alone starts a game;
    // anything else gets one short pointer.
    const dmCmd = parseCommand(message.text) ?? menuPick(chatId, message.text) ?? (/^(play|game|go)\b/i.test(message.text.trim()) ? parseCommand("/play") : null);
    if (dmCmd?.type === "group") return groupCommand(chatId, dmCmd.raw);
    if (dmCmd?.type === "join") return joinParty(chatId, dmCmd.code);
    // "join TACO42" or just "taco42": someone joining a friend's group code.
    const code = normalizeCode(message.text);
    if (code && (/^\s*\/?join/i.test(message.text) || isActiveCode(code))) return joinParty(chatId, code);
    if (dmCmd) return run(chatId, dmCmd);
    await sendText(chatId, "Hey! 🎄 Text /play and I'll make you a party game (/stop ends it, /new swaps it, /help for more). To play with friends, send /group: I'll give you a code they text me, then I start a group with everyone.");
    return;
  }

  const cmd = parseCommand(message.text) ?? menuPick(chatId, message.text);
  // Linq marks the chat OPTED_OUT on the very message that says STOP, so let an opt-out
  // command run first (it sends the one allowed confirmation), then trust the flag.
  const health = (message.raw as LinqRawMessage | undefined)?.chat?.health_status?.status;
  if (health === "OPTED_OUT" && cmd?.type !== "optout") setOptedOut(chatId, true);
  if (!cmd) return;
  await run(chatId, cmd);
}

/** "/group" alone: a code; "/group go": start it; "/group cancel"; "/group <numbers>": add them directly. */
function groupCommand(chatId: string, raw: string): Promise<void> {
  const r = raw.trim().toLowerCase();
  if (!r) return openParty(chatId);
  if (/^(?:go|start|now|ready|done)$/.test(r)) return goParty(chatId);
  if (/^(?:cancel|stop|drop)$/.test(r)) return cancelParty(chatId);
  return startGroupFromDm(chatId, raw);
}

/** A bare "2" right after /games picks that game (any other time it's just conversation). */
function menuPick(chatId: string, text: string): Command | null {
  const n = parseBareNumber(text);
  const shownAt = getGroup(chatId)?.games_menu_at;
  if (n === null || !shownAt || Date.now() - shownAt > MENU_WINDOW_MS) return null;
  return { type: "pick", n };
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
    case "stop": {
      const stopped = await stopActiveGame(chatId);
      await sendText(chatId, stopped ? "🛑 Game stopped. /play whenever you want a new one." : "Nothing's running right now. /play to start a game!");
      return;
    }
    case "new":
      await stopActiveGame(chatId);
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
    case "credits":
      return creditsReply(chatId);
    case "group":
    case "join":
      // Group codes work in 1:1 chats (this already is a group).
      await sendText(chatId, "That works in a 1:1 text with me: /group gets a code, and friends text \"join\" plus the code to me.");
      return;
    case "games":
      await sendText(chatId, savedGamesText(chatId));
      return;
    case "pick":
      return playSavedGame(chatId, cmd.n);
    case "forget": {
      const gone = cmd.n === null ? undefined : forgetSavedGame(chatId, cmd.n);
      await sendText(chatId, gone ? `🗑️ Removed "${gone.title}" from this chat's games.` : "Which one? /games shows the numbers, then /forget 2 (for example).");
      return;
    }
  }
}

// Group messages that aren't @-mentions arrive as "new messages"; route everything through one handler.
bot.onNewMessage(handleAll);
bot.onNewMention(handleAll);
bot.onSubscribedMessage(handleAll);
bot.onDirectMessage((thread, message, _channel, context) => handleAll(thread, message, context));

// 👍 on the RSVP message = "I'm in". Linq `like` maps to Chat SDK `thumbs_up` (Linq Chat SDK docs).
bot.onReaction(["thumbs_up"], async (event) => {
  if (event.user.isMe) return;
  recordRsvp(event.messageId, event.user.userId, event.added);
});

export { formatWhen };
