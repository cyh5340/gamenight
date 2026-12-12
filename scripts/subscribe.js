// Creates the Linq webhook subscription and prints the signing secret (shown ONCE; put it in .env).
// Usage: node --env-file=.env scripts/subscribe.js
const url = `${process.env.PUBLIC_URL.replace(/\/$/, '')}/webhook/linq?version=2026-02-03`;
const res = await fetch('https://api.linqapp.com/api/partner/v3/webhook-subscriptions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${process.env.LINQ_API_KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ target_url: url, subscribed_events: ['message.received'] }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok) { console.error(res.status, body); process.exit(1); }
console.log('subscribed:', url);
console.log('LINQ_WEBHOOK_SECRET=' + body.signing_secret);
