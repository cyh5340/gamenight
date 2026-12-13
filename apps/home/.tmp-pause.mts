import { LuxorSandbox, stdoutText } from "@luxorai/sandbox";
process.loadEnvFile("../../.env");
const t0 = Date.now(); const lap = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const sb = new LuxorSandbox();
const s = await sb.createAndWait({ name: "gamenight-pause-test", snapshotId: process.env.ROOM_SNAPSHOT_ID, cpuCores: 1, memoryMb: 2048, sticky: true, tags: ["gamenight", "test"] });
lap(`created ${s.id} state=${s.state} timeoutAt=${s.timeoutAt?.toISOString?.()}`);
try {
  const r = await s.exec("bash", { args: ["-lc", "cd ~/kit && (PORT=8080 setsid nohup node server.js > ~/srv.log 2>&1 &) ; for i in $(seq 1 30); do curl -sf localhost:8080/healthz && exit 0; sleep 0.3; done; exit 1"], timeoutMs: 30_000 });
  lap(`server: ${stdoutText(r).trim()}`);
  const pid1 = stdoutText(await s.exec("bash", { args: ["-lc", "pgrep -f 'node server.js' | head -1"] })).trim();
  const url = (await s.exposePort(8080)).previewUrl.replace(/\/$/, "");
  const probe = async () => { try { const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(6000) }); return `${res.status} ${await res.text()}`; } catch (e) { return `ERR ${(e as Error).message}`; } };
  for (let i = 0; i < 20 && !(await probe()).startsWith("200"); i++) await new Promise((x) => setTimeout(x, 1000));
  lap(`public before pause: ${await probe()}  url=${url}`);
  let t = Date.now(); await s.pause(); lap(`pause() took ${((Date.now() - t) / 1000).toFixed(1)}s`);
  await s.refresh(); lap(`state=${s.state} pausedAt=${(s as any).pausedAt?.toISOString?.()}`);
  lap(`public while paused: ${await probe()}`);
  t = Date.now(); await s.resume(); lap(`resume() took ${((Date.now() - t) / 1000).toFixed(1)}s`);
  await s.refresh(); lap(`state=${s.state}`);
  t = Date.now(); let p = await probe(); while (!p.startsWith("200") && Date.now() - t < 30000) { await new Promise((x) => setTimeout(x, 500)); p = await probe(); }
  lap(`public after resume (+${((Date.now() - t) / 1000).toFixed(1)}s): ${p}`);
  const pid2 = stdoutText(await s.exec("bash", { args: ["-lc", "pgrep -f 'node server.js' | head -1"] })).trim();
  lap(`server pid before=${pid1} after=${pid2} (same process: ${pid1 === pid2})`);
  const again = (await s.exposePort(8080)).previewUrl.replace(/\/$/, "");
  lap(`exposePort again -> same URL: ${again === url}`);
  console.log(JSON.stringify(Object.fromEntries(Object.entries(s as any).filter(([k]) => /paus|retent|sticky|timeout|state/i.test(k))), null, 0));
} finally { await s.close(); lap("terminated"); }
