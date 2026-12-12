import express from 'express';
import { sendText, sendLink, verifyWebhook, parseInbound } from './lib/linq.js';
import { remember, recentLines, tryStartDrop } from './lib/memory.js';
import { makeGame, GAMES_DIR } from './lib/generate.js';
import { say } from './lib/voice.js';
import { injectPause } from './lib/pause.js';
import fs from 'node:fs/promises';
import path from 'node:path';

const app = express();
const PORT = process.env.PORT || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

const seenEvents = new Set(); // dedupe on event_id (Linq retries keep the same id)

app.get('/health', (_req, res) => res.json({ ok: true }));

// Landing page data: the bot's iMessage number people add to their group chat.
const BOT_PHONE = (process.env.BOT_PHONE_NUMBER || '').replace(/[^\d+]/g, '');
const BOT_NAME = process.env.BOT_NAME || 'GC Games';

function prettyPhone(e164) {
  const m = e164.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

app.get('/api/info', (_req, res) => {
  res.json({ name: BOT_NAME, phone: BOT_PHONE || null, display: BOT_PHONE ? prettyPhone(BOT_PHONE) : null });
});

// vCard so people can save the bot as a contact before adding it to a group.
app.get('/contact.vcf', (_req, res) => {
  if (!BOT_PHONE) return res.sendStatus(404);
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${BOT_NAME}`, `N:;${BOT_NAME};;;`,
    `TEL;TYPE=CELL:${BOT_PHONE}`, `URL:${PUBLIC_URL}`, 'END:VCARD', ''].join('\r\n');
  res.set('Content-Type', 'text/vcard; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="gc-games.vcf"');
  res.send(vcf);
});

// Raw body is required: the signature covers the exact bytes.
app.post('/webhook/linq', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
  if (process.env.SKIP_WEBHOOK_VERIFY !== '1' && !verifyWebhook(raw, req.headers)) {
    console.warn('[webhook] bad signature');
    return res.sendStatus(401);
  }

  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200); // ack fast; do the slow work after

  const msg = parseInbound(payload);
  if (!msg) return;
  if (msg.eventId) {
    if (seenEvents.has(msg.eventId)) return;
    seenEvents.add(msg.eventId);
    if (seenEvents.size > 5000) seenEvents.delete(seenEvents.values().next().value);
  }

  handleMessage(msg).catch((err) => console.error('[webhook] handler error', err));
});

async function handleMessage({ chatId, sender, text }) {
  const cmd = text.toLowerCase().trim();
  console.log(`[inbound] chat=${chatId.slice(0, 8)}… ${cmd.length} chars`);

  if (/^drop[!.]*$/.test(cmd)) return drop(chatId);
  if (/^(gc )?help$/.test(cmd)) return sendText(chatId, say.help());
  if (/^(hi|hey|hello|yo|sup)[!.]* (bot|gc ?games)[!.]*$/.test(cmd)) return sendText(chatId, say.hello());

  remember(chatId, sender, text); // in memory only, for inside-joke flavor
}

export async function drop(chatId, { theme } = {}) {
  if (!tryStartDrop(chatId)) return sendText(chatId, say.cooldown());

  await sendText(chatId, say.building()).catch((e) => console.error(e));
  // Generation can take a while; reassure the chat once if it does.
  const nudge = setTimeout(() => sendText(chatId, say.stillBuilding()).catch(() => {}), 45_000);
  let result;
  try {
    result = await makeGame({ lines: recentLines(chatId), theme });
  } finally {
    clearTimeout(nudge);
  }
  const { file, fallback, title } = result;
  const url = `${PUBLIC_URL}/games/${file}`;

  await sendText(chatId, fallback ? say.fallback() : say.dropped(title));
  await sendLink(chatId, url); // link parts must be sent alone
  console.log(`[drop] ${chatId} -> ${url}${fallback ? ' (fallback)' : ''}`);
}

// Score reporting (roadmap step 4): stub that just logs for now.
app.post('/score', express.json({ type: '*/*', limit: '10kb' }), (req, res) => {
  console.log('[score]', req.body);
  res.sendStatus(204);
});

// Dev helper: trigger a drop without texting. Disabled unless SKIP_WEBHOOK_VERIFY=1.
app.post('/dev/drop/:chatId', async (req, res) => {
  if (process.env.SKIP_WEBHOOK_VERIFY !== '1') return res.sendStatus(404);
  drop(req.params.chatId).catch((e) => console.error(e));
  res.json({ ok: true });
});

// Games get the universal pause button injected at serve time (covers old games and the fallback too).
const BUNDLED_GAMES = path.resolve('public/games'); // fallback.html ships with the code
app.get('/games/:file', async (req, res, next) => {
  const { file } = req.params;
  if (!/^[\w-]+\.html$/.test(file)) return next();
  try {
    const html = await fs
      .readFile(path.join(GAMES_DIR, file), 'utf8')
      .catch(() => fs.readFile(path.join(BUNDLED_GAMES, file), 'utf8'));
    res.type('html').set('Cache-Control', 'no-cache').send(injectPause(html));
  } catch {
    next();
  }
});

app.use(express.static('public'));

app.listen(PORT, () => {
  console.log(`gc-games listening on :${PORT}`);
  console.log(`webhook URL: ${PUBLIC_URL}/webhook/linq?version=2026-02-03`);
});
