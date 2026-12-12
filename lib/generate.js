import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import OpenAI from 'openai';

// Generated games live here. On Railway point GAMES_DIR at a volume (e.g. /data/games) so links survive redeploys.
export const GAMES_DIR = path.resolve(process.env.GAMES_DIR || 'public/games');
const FALLBACK = 'fallback.html';

let client;
function openai() {
  client ??= new OpenAI(); // reads OPENAI_API_KEY
  return client;
}

const SYSTEM = `You make tiny, chill, funny browser games for a group chat of friends.
Output ONE complete self-contained HTML document and nothing else: no markdown fences, no commentary.
Hard rules:
- All CSS and JS inline. No external scripts, fonts, images, audio files or network requests.
- Use a <canvas> for the game. Draw everything with shapes, emoji or text.
- Must work on a phone: touch controls first, mouse/keyboard as a bonus. Fill the viewport, no scrolling.
- Playable in under 60 seconds per round, with a visible score and a restart button.
- On game over call: window.reportScore && window.reportScore(score)
- Title screen shows the game name and a one-line instruction; tap to start.
- Tone: gentle teasing and wholesome absurdity. Nothing mean, sexual, or about sensitive personal topics
  (health, money, relationships, appearance, religion, politics). Never include names, numbers or emails.
- Pausing is handled for you: the host injects a 40px pause button on the right edge, 70-110px from the top, and auto-pauses when the
  tab is hidden. Do NOT build your own pause, and keep that spot (right 60px, 60-120px from the top) free of buttons and HUD. Put the HUD in the top 60px.
  Drive the game with requestAnimationFrame and time it with the frame timestamp or performance.now().
- No errors in the console. Keep it under ~400 lines.`;

function userPrompt(lines, theme) {
  const jokes = lines.length
    ? `Recent group chat lines (anonymized) to loosely riff on for inside-joke flavor. Pick one fun, harmless motif; don't quote anyone directly:\n${lines.join('\n')}`
    : 'No chat context yet; invent a cozy, silly premise.';
  return `${theme ? `Theme for this week: ${theme}\n\n` : ''}${jokes}\n\nMake this week's game.`;
}

function extractHtml(text = '') {
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?)```/i);
  const html = (fenced ? fenced[1] : text).trim();
  const start = html.search(/<!doctype html|<html/i);
  return start >= 0 ? html.slice(start) : html;
}

// Cheap static checks. Roadmap step 2 replaces this with a headless Chromium run.
function looksValid(html) {
  return (
    /<html[\s>]/i.test(html) &&
    /<\/html>/i.test(html) &&
    /<canvas/i.test(html) &&
    /<script/i.test(html) &&
    !/<script[^>]+src=/i.test(html) &&
    html.length > 1500
  );
}

async function generateOnce(lines, theme) {
  const res = await openai().chat.completions.create({
    model: process.env.OPENAI_MODEL || 'gpt-5.5',
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: userPrompt(lines, theme) },
    ],
  });
  return extractHtml(res.choices[0]?.message?.content);
}

// Always resolves to a playable game file name (falls back if generation fails).
let dirReady;
export async function makeGame({ lines = [], theme, attempts = 3 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const html = await generateOnce(lines, theme);
      if (!looksValid(html)) throw new Error('failed static validation');
      const file = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}.html`;
      await (dirReady ??= fs.mkdir(GAMES_DIR, { recursive: true }));
      await fs.writeFile(path.join(GAMES_DIR, file), injectScoreHook(html));
      const title = html.match(/<title[^>]*>([^<]{1,60})<\/title>/i)?.[1]?.trim();
      return { file, fallback: false, title };
    } catch (err) {
      console.warn(`[generate] attempt ${i}/${attempts} failed: ${err.message}`);
    }
  }
  return { file: FALLBACK, fallback: true };
}

// Defines window.reportScore before the game's own scripts run.
// Roadmap step 4 wires this to POST /score.
function injectScoreHook(html) {
  const hook = `<script>window.reportScore=function(s){try{navigator.sendBeacon&&navigator.sendBeacon('/score',new Blob([JSON.stringify({game:location.pathname,score:s})],{type:'application/json'}))}catch(e){}};</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + hook) : hook + html;
}
