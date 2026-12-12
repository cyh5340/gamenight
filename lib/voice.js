// The bot's personality: every line it texts lives here, picked at random so it doesn't sound like a robot.
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export const say = {
  building: () => pick([
    '🔨 Building… give me a minute',
    '🛠️ Building… hammering pixels together',
    '🧑‍🍳 Building… do NOT open the oven',
    '🧪 Building… mixing questionable chemicals',
    '🏗️ Building… hard hats on, everyone',
    '🎰 Building… rolling the game dice',
    '🐢 Building… (fast, I promise)',
    '🔮 Building… consulting the group chat spirits',
  ]),

  stillBuilding: () => pick([
    '⏳ still building, this one is ambitious',
    "🧱 almost there. it's load-bearing now",
    "😤 the game is fighting back. stand by",
    '🫠 still cooking. art takes time',
  ]),

  dropped: (title) => pick([
    `🎮 NEW GAME JUST DROPPED${title ? `: ${title}` : ''}\nhigh score wins bragging rights till Sunday`,
    `🚨 fresh game alert${title ? `: ${title}` : ''} 🚨\nwho's taking the crown?`,
    `✨ ${title || 'your game'} is ready ✨\nloser picks the next movie (jk) (unless?)`,
    `📦 delivery for the group chat${title ? `: ${title}` : ''}\nscreenshot your score or it didn't happen`,
  ]),

  fallback: () => pick([
    "🙃 the game oven jammed, so here's a classic while I fix it",
    '🫣 new game crashed in the lab. enjoy this vintage one instead',
    "🔧 I broke something. here's an old favorite, no one tell my boss",
  ]),

  cooldown: () => pick([
    '✋ one sec, still building the last one',
    '😵‍💫 one game at a time, I only have two hands (zero hands)',
    '🍳 already cooking, patience gamers',
  ]),

  help: () =>
    "👋 I'm GC Games. I drop a tiny game for this chat every Sunday.\n" +
    'text "drop" for one right now 🎮',

  hello: () => pick([
    '👋 hi. text "drop" and I\'ll make you a game',
    '🫡 reporting for duty. say "drop" when ready',
    '👀 you rang? text "drop" for a fresh game',
  ]),
};
