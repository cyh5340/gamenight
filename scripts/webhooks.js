// List or delete Linq webhook subscriptions.
// Usage: node --env-file=.env scripts/webhooks.js            (list)
//        node --env-file=.env scripts/webhooks.js delete <id>
// When moving from ngrok to Railway, delete the ngrok one so each text isn't handled twice.
const BASE = 'https://api.linqapp.com/api/partner/v3/webhook-subscriptions';
const headers = { Authorization: `Bearer ${process.env.LINQ_API_KEY}` };
const [cmd, id] = process.argv.slice(2);

if (cmd === 'delete') {
  if (!id) { console.error('usage: webhooks.js delete <subscriptionId>'); process.exit(1); }
  const res = await fetch(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE', headers });
  console.log(res.ok ? `deleted ${id}` : `${res.status} ${await res.text()}`);
  process.exit(res.ok ? 0 : 1);
}

const res = await fetch(BASE, { headers });
if (!res.ok) { console.error(res.status, await res.text()); process.exit(1); }
for (const s of (await res.json()).subscriptions ?? []) {
  console.log(`${s.id}  ${s.is_active ? 'active ' : 'inactive'}  ${s.subscribed_events.join(',')}  ${s.target_url}`);
}
