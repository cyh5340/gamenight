// Who Said It? — players submit short anonymous lines, then guess who wrote each one.
// Correct guess: +1 to the guesser. Wrong guess: +1 to the author (they fooled someone).
// Ends with a quick vote for the funniest line.

import {
  findPlayer,
  handOffHost,
  join,
  kick,
  rank,
  setConnection,
  type Seats,
} from "../players.js";
import {
  DEFAULT_TIMING,
  GAME_TITLES,
  type CommonAction,
  type CreateOptions,
  type GameDefinition,
  type GameSummary,
  type Outcome,
  type TimingSettings,
} from "../types.js";
import { cleanText, shuffle } from "../util.js";

export const WSI_RULES = {
  minPlayers: 3,
  linesMin: 2,
  linesMax: 3,
  lineMaxLen: 120,
  maxRounds: 12,
  themeMaxLen: 60,
} as const;

export const WSI_THEMES = [
  "Holiday hot take",
  "Worst gift you've ever received",
  "Something only this group would get",
  "A confession from this year",
  "Your most controversial food opinion",
  "The pettiest thing you've ever done",
];

export type WsiPhase = "lobby" | "vote" | "reveal" | "funniest" | "results";

export interface WsiLine {
  id: string;
  authorId: string;
  text: string;
}

export interface WsiRound {
  lineId: string;
  /** voterId -> suspectId */
  votes: Record<string, string>;
}

export interface WsiState extends Seats {
  kind: "who-said-it";
  phase: WsiPhase;
  theme: string;
  lines: WsiLine[];
  /** Fixed at start: the lines that will be played, in order. */
  rounds: WsiRound[];
  roundIndex: number;
  /** Players who had lines when the game started; the possible answers. */
  suspects: string[];
  /** Every name ever seated, so reveals still work after a kick. */
  names: Record<string, string>;
  scores: Record<string, number>;
  /** voterId -> lineId */
  funniestVotes: Record<string, string>;
  deadline: number | null;
  timing: TimingSettings;
  seed: number;
  nextLineNum: number;
  startedAt: number | null;
  endedAt: number | null;
}

export type WsiAction =
  | CommonAction
  | { type: "submitLine"; playerId: string; text: string }
  | { type: "removeLine"; playerId: string; lineId: string }
  | { type: "setTheme"; playerId: string; theme: string }
  | { type: "vote"; playerId: string; suspectId: string }
  | { type: "voteFunniest"; playerId: string; lineId: string };

export interface WsiView {
  kind: "who-said-it";
  phase: WsiPhase;
  theme: string;
  deadline: number | null;
  timing: TimingSettings;
  rules: typeof WSI_RULES;
  you: { id: string; name: string; isHost: boolean; lines: { id: string; text: string }[] } | null;
  players: {
    id: string;
    name: string;
    connected: boolean;
    isHost: boolean;
    lineCount: number;
    score: number;
    hasVoted: boolean;
  }[];
  canStart: boolean;
  startBlocker: string | null;
  round: {
    index: number;
    total: number;
    line: { id: string; text: string };
    suspects: { id: string; name: string }[];
    isYourLine: boolean;
    yourVote: string | null;
    votedCount: number;
    eligibleCount: number;
  } | null;
  reveal: {
    authorId: string;
    authorName: string;
    votes: { voterName: string; suspectName: string; correct: boolean }[];
    fooled: number;
    correct: number;
  } | null;
  funniest: {
    lines: { id: string; text: string; mine: boolean }[];
    yourVote: string | null;
    votedCount: number;
    eligibleCount: number;
  } | null;
  summary: GameSummary | null;
}

const err = (state: WsiState, error: string): Outcome<WsiState> => ({ state, error });

export function createWhoSaidIt(opts: CreateOptions): WsiState {
  return {
    kind: "who-said-it",
    phase: "lobby",
    theme: cleanText(opts.theme, WSI_RULES.themeMaxLen) || WSI_THEMES[0]!,
    players: [],
    hostId: null,
    kicked: [],
    lines: [],
    rounds: [],
    roundIndex: 0,
    suspects: [],
    names: {},
    scores: {},
    funniestVotes: {},
    deadline: null,
    timing: { ...DEFAULT_TIMING, ...opts.settings },
    seed: opts.seed | 0,
    nextLineNum: 1,
    startedAt: null,
    endedAt: null,
  };
}

function linesOf(s: WsiState, playerId: string): WsiLine[] {
  return s.lines.filter((l) => l.authorId === playerId);
}

function readyAuthors(s: WsiState): string[] {
  return s.players
    .filter((p) => linesOf(s, p.id).length >= WSI_RULES.linesMin)
    .map((p) => p.id);
}

export function startBlocker(s: WsiState): string | null {
  if (s.phase !== "lobby") return "Already started.";
  const ready = readyAuthors(s).length;
  if (ready < WSI_RULES.minPlayers) {
    return `Need ${WSI_RULES.minPlayers} players with ${WSI_RULES.linesMin}+ lines (${ready} ready).`;
  }
  return null;
}

/** Pick lines round-robin across authors so everyone gets played, capped at maxRounds. */
function planRounds(s: WsiState): { rounds: WsiRound[]; seed: number } {
  let seed = s.seed;
  const authors = s.players.map((p) => p.id).filter((id) => linesOf(s, id).length > 0);
  const [authorOrder, s1] = shuffle(authors, seed);
  seed = s1;
  const queues: WsiLine[][] = [];
  for (const a of authorOrder) {
    const [q, sN] = shuffle(linesOf(s, a), seed);
    seed = sN;
    queues.push(q);
  }
  const picked: WsiLine[] = [];
  while (picked.length < WSI_RULES.maxRounds && queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      const line = q.shift();
      if (line && picked.length < WSI_RULES.maxRounds) picked.push(line);
    }
  }
  return { rounds: picked.map((l) => ({ lineId: l.id, votes: {} })), seed };
}

function currentRound(s: WsiState): WsiRound | undefined {
  return s.rounds[s.roundIndex];
}

function lineById(s: WsiState, id: string): WsiLine | undefined {
  return s.lines.find((l) => l.id === id);
}

/** Players who can vote on the current round (everyone seated except the author). */
function roundVoters(s: WsiState, round: WsiRound): string[] {
  const author = lineById(s, round.lineId)?.authorId;
  return s.players.map((p) => p.id).filter((id) => id !== author);
}

function playedLines(s: WsiState): WsiLine[] {
  return s.rounds
    .slice(0, s.roundIndex + 1)
    .map((r) => lineById(s, r.lineId))
    .filter((l): l is WsiLine => !!l);
}

function funniestVoters(s: WsiState): string[] {
  const played = playedLines(s);
  return s.players
    .map((p) => p.id)
    .filter((id) => played.some((l) => l.authorId !== id));
}

function allConnectedVoted(s: WsiState, voters: string[], votes: Record<string, string>): boolean {
  const waiting = voters.filter((id) => findPlayer(s, id)?.connected && !(id in votes));
  return waiting.length === 0 && Object.keys(votes).length > 0;
}

// ---- phase transitions ----------------------------------------------------

function enterVote(s: WsiState, index: number, now: number): WsiState {
  return { ...s, phase: "vote", roundIndex: index, deadline: now + s.timing.voteMs };
}

function enterReveal(s: WsiState, now: number): WsiState {
  const round = currentRound(s);
  if (!round) return s;
  const author = lineById(s, round.lineId)?.authorId;
  const scores = { ...s.scores };
  for (const [voter, suspect] of Object.entries(round.votes)) {
    if (suspect === author) scores[voter] = (scores[voter] ?? 0) + 1;
    else if (author) scores[author] = (scores[author] ?? 0) + 1;
  }
  return { ...s, phase: "reveal", scores, deadline: now + s.timing.revealMs };
}

function enterFunniest(s: WsiState, now: number): WsiState {
  return { ...s, phase: "funniest", deadline: now + s.timing.finalVoteMs };
}

function enterResults(s: WsiState, now: number): WsiState {
  return { ...s, phase: "results", deadline: null, endedAt: now };
}

function advance(s: WsiState, now: number): WsiState {
  switch (s.phase) {
    case "vote":
      return enterReveal(s, now);
    case "reveal":
      return s.roundIndex + 1 < s.rounds.length
        ? enterVote(s, s.roundIndex + 1, now)
        : enterFunniest(s, now);
    case "funniest":
      return enterResults(s, now);
    default:
      return s;
  }
}

// ---- reducer ----------------------------------------------------------------

export function reduceWhoSaidIt(s: WsiState, a: WsiAction, now: number): Outcome<WsiState> {
  switch (a.type) {
    case "join": {
      const out = join(s, a.playerId, a.name, now, s.phase === "lobby");
      if (out.error) return out;
      const p = findPlayer(out.state, a.playerId)!;
      return { state: { ...out.state, names: { ...out.state.names, [p.id]: p.name } } };
    }
    case "connection":
      return { state: setConnection(s, a.playerId, a.connected, now) };
    case "kick": {
      const out = kick(s, a.playerId, a.targetId);
      if (out.error || s.phase !== "lobby") return out;
      // In the lobby a kicked player's lines go with them.
      return { state: { ...out.state, lines: out.state.lines.filter((l) => l.authorId !== a.targetId) } };
    }
    case "setTheme": {
      if (s.phase !== "lobby") return err(s, "Too late to change the theme.");
      if (s.hostId !== a.playerId) return err(s, "Only the host can change the theme.");
      const theme = cleanText(a.theme, WSI_RULES.themeMaxLen);
      if (!theme) return err(s, "Theme can't be empty.");
      return { state: { ...s, theme } };
    }
    case "submitLine": {
      if (s.phase !== "lobby") return err(s, "Lines are locked once the game starts.");
      if (!findPlayer(s, a.playerId)) return err(s, "Join first.");
      const text = cleanText(a.text, WSI_RULES.lineMaxLen);
      if (!text) return err(s, "Write something first.");
      if (linesOf(s, a.playerId).length >= WSI_RULES.linesMax) {
        return err(s, `Max ${WSI_RULES.linesMax} lines each.`);
      }
      if (s.lines.some((l) => l.text.toLowerCase() === text.toLowerCase())) {
        return err(s, "Someone already wrote that one.");
      }
      const line: WsiLine = { id: `l${s.nextLineNum}`, authorId: a.playerId, text };
      return { state: { ...s, lines: [...s.lines, line], nextLineNum: s.nextLineNum + 1 } };
    }
    case "removeLine": {
      if (s.phase !== "lobby") return err(s, "Lines are locked once the game starts.");
      const line = lineById(s, a.lineId);
      if (!line || line.authorId !== a.playerId) return err(s, "Not your line.");
      return { state: { ...s, lines: s.lines.filter((l) => l.id !== a.lineId) } };
    }
    case "start": {
      if (s.hostId !== a.playerId) return err(s, "Only the host can start.");
      const blocker = startBlocker(s);
      if (blocker) return err(s, blocker);
      // Players who never wrote enough lines still play (they vote); their lines are dropped.
      const ready = new Set(readyAuthors(s));
      const trimmed = { ...s, lines: s.lines.filter((l) => ready.has(l.authorId)) };
      const { rounds, seed } = planRounds(trimmed);
      const scores = Object.fromEntries(s.players.map((p) => [p.id, 0]));
      const started: WsiState = {
        ...trimmed,
        rounds,
        seed,
        scores,
        suspects: [...ready],
        startedAt: now,
      };
      return { state: enterVote(started, 0, now) };
    }
    case "vote": {
      if (s.phase !== "vote") return err(s, "Voting is closed.");
      const round = currentRound(s);
      if (!round) return err(s, "No round in progress.");
      if (!roundVoters(s, round).includes(a.playerId)) return err(s, "You can't vote on your own line.");
      if (a.suspectId === a.playerId || !s.suspects.includes(a.suspectId)) {
        return err(s, "Pick someone else.");
      }
      const updated: WsiRound = { ...round, votes: { ...round.votes, [a.playerId]: a.suspectId } };
      const rounds = s.rounds.map((r, i) => (i === s.roundIndex ? updated : r));
      const next = { ...s, rounds };
      return {
        state: allConnectedVoted(next, roundVoters(next, updated), updated.votes)
          ? enterReveal(next, now)
          : next,
      };
    }
    case "voteFunniest": {
      if (s.phase !== "funniest") return err(s, "Not voting on lines right now.");
      const line = playedLines(s).find((l) => l.id === a.lineId);
      if (!line) return err(s, "Pick one of the lines.");
      if (line.authorId === a.playerId) return err(s, "Nice try. Pick someone else's line.");
      if (!findPlayer(s, a.playerId)) return err(s, "Join first.");
      const funniestVotes = { ...s.funniestVotes, [a.playerId]: a.lineId };
      const next = { ...s, funniestVotes };
      return {
        state: allConnectedVoted(next, funniestVoters(next), funniestVotes)
          ? enterResults(next, now)
          : next,
      };
    }
    case "skip": {
      if (s.hostId !== a.playerId) return err(s, "Only the host can skip.");
      if (s.phase === "lobby" || s.phase === "results") return err(s, "Nothing to skip.");
      return { state: advance(s, now) };
    }
  }
}

export function tickWhoSaidIt(s: WsiState, now: number): WsiState {
  let next = handOffHost(s, now, s.timing.hostTimeoutMs);
  if (next.deadline !== null && now >= next.deadline) next = advance(next, now);
  return next;
}

// ---- views & summary ------------------------------------------------------------

function nameOf(s: WsiState, id: string): string {
  return s.names[id] ?? "Someone";
}

export function viewWhoSaidIt(s: WsiState, playerId: string | null): WsiView {
  const me = playerId ? findPlayer(s, playerId) : undefined;
  const round = currentRound(s);
  const inRound = (s.phase === "vote" || s.phase === "reveal") && round;
  const roundLine = round ? lineById(s, round.lineId) : undefined;

  const hasVoted = (id: string): boolean => {
    if (s.phase === "vote" && round) return id in round.votes;
    if (s.phase === "funniest") return id in s.funniestVotes;
    return false;
  };

  const blocker = startBlocker(s);

  let roundView: WsiView["round"] = null;
  if (inRound && roundLine) {
    roundView = {
      index: s.roundIndex,
      total: s.rounds.length,
      line: { id: roundLine.id, text: roundLine.text },
      suspects: s.suspects
        .filter((id) => id !== playerId)
        .map((id) => ({ id, name: nameOf(s, id) })),
      isYourLine: roundLine.authorId === playerId,
      yourVote: (playerId && round.votes[playerId]) || null,
      votedCount: Object.keys(round.votes).length,
      eligibleCount: roundVoters(s, round).length,
    };
  }

  let revealView: WsiView["reveal"] = null;
  if (s.phase === "reveal" && round && roundLine) {
    const votes = Object.entries(round.votes).map(([voter, suspect]) => ({
      voterName: nameOf(s, voter),
      suspectName: nameOf(s, suspect),
      correct: suspect === roundLine.authorId,
    }));
    revealView = {
      authorId: roundLine.authorId,
      authorName: nameOf(s, roundLine.authorId),
      votes,
      fooled: votes.filter((v) => !v.correct).length,
      correct: votes.filter((v) => v.correct).length,
    };
  }

  let funniestView: WsiView["funniest"] = null;
  if (s.phase === "funniest") {
    funniestView = {
      lines: playedLines(s).map((l) => ({ id: l.id, text: l.text, mine: l.authorId === playerId })),
      yourVote: (playerId && s.funniestVotes[playerId]) || null,
      votedCount: Object.keys(s.funniestVotes).length,
      eligibleCount: funniestVoters(s).length,
    };
  }

  return {
    kind: "who-said-it",
    phase: s.phase,
    theme: s.theme,
    deadline: s.deadline,
    timing: s.timing,
    rules: WSI_RULES,
    you: me
      ? {
          id: me.id,
          name: me.name,
          isHost: s.hostId === me.id,
          lines: linesOf(s, me.id).map((l) => ({ id: l.id, text: l.text })),
        }
      : null,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      connected: p.connected,
      isHost: s.hostId === p.id,
      lineCount: linesOf(s, p.id).length,
      score: s.scores[p.id] ?? 0,
      hasVoted: hasVoted(p.id),
    })),
    canStart: blocker === null,
    startBlocker: blocker,
    round: roundView,
    reveal: revealView,
    funniest: funniestView,
    summary: s.phase === "results" ? summarizeWhoSaidIt(s) : null,
  };
}

export function summarizeWhoSaidIt(s: WsiState): GameSummary {
  const revealedRounds =
    s.phase === "lobby" ? [] : s.rounds.slice(0, s.phase === "vote" ? s.roundIndex : s.roundIndex + 1);

  const standings = rank(
    s.players.map((p) => ({ playerId: p.id, name: p.name, score: s.scores[p.id] ?? 0 })),
  );

  // Per-author fooled rate across all their played lines.
  const authorStats = new Map<string, { fooled: number; votes: number }>();
  const guesserStats = new Map<string, number>();
  for (const r of revealedRounds) {
    const author = lineById(s, r.lineId)?.authorId;
    if (!author) continue;
    const st = authorStats.get(author) ?? { fooled: 0, votes: 0 };
    for (const [voter, suspect] of Object.entries(r.votes)) {
      st.votes++;
      if (suspect !== author) st.fooled++;
      else guesserStats.set(voter, (guesserStats.get(voter) ?? 0) + 1);
    }
    authorStats.set(author, st);
  }

  const awards: GameSummary["awards"] = [];
  const top = standings.filter((r) => r.rank === 1 && r.score > 0);
  if (top.length > 0) {
    awards.push({
      key: "winner",
      label: "Winner",
      name: top.map((t) => t.name).join(" & "),
      detail: `${top[0]!.score} pts`,
    });
  }
  const rated = [...authorStats.entries()]
    .filter(([, st]) => st.votes > 0)
    .map(([id, st]) => ({ id, rate: st.fooled / st.votes, ...st }));
  if (rated.length >= 2) {
    const byRate = rated.slice().sort((a, b) => b.rate - a.rate || b.votes - a.votes);
    const mysterious = byRate[0]!;
    const obvious = byRate[byRate.length - 1]!;
    awards.push({
      key: "mysterious",
      label: "Most mysterious",
      name: nameOf(s, mysterious.id),
      detail: `fooled ${mysterious.fooled} of ${mysterious.votes}`,
    });
    if (obvious.rate < mysterious.rate) {
      awards.push({
        key: "obvious",
        label: "Most obvious",
        name: nameOf(s, obvious.id),
        detail: `spotted ${obvious.votes - obvious.fooled} of ${obvious.votes} times`,
      });
    }
  }
  const sharpest = [...guesserStats.entries()].sort((a, b) => b[1] - a[1])[0];
  if (sharpest && sharpest[1] >= 2) {
    awards.push({
      key: "sharpest",
      label: "Sharpest eye",
      name: nameOf(s, sharpest[0]),
      detail: `${sharpest[1]} correct guesses`,
    });
  }

  let bestLine: GameSummary["bestLine"] = null;
  const tally = new Map<string, number>();
  for (const lineId of Object.values(s.funniestVotes)) tally.set(lineId, (tally.get(lineId) ?? 0) + 1);
  const order = s.rounds.map((r) => r.lineId);
  const best = [...tally.entries()].sort(
    (a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]),
  )[0];
  if (best) {
    const line = lineById(s, best[0]);
    if (line) bestLine = { text: line.text, author: nameOf(s, line.authorId), votes: best[1] };
  }

  return {
    kind: "who-said-it",
    title: GAME_TITLES["who-said-it"],
    theme: s.theme,
    playerCount: s.players.length,
    roundsPlayed: revealedRounds.length,
    standings,
    awards,
    bestLine,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
  };
}

export const whoSaidIt: GameDefinition<WsiState, WsiAction, WsiView> = {
  kind: "who-said-it",
  create: createWhoSaidIt,
  reduce: reduceWhoSaidIt,
  tick: tickWhoSaidIt,
  view: viewWhoSaidIt,
  isOver: (s) => s.phase === "results",
  summarize: summarizeWhoSaidIt,
};
