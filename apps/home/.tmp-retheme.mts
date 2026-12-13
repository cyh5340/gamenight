// End-to-end re-theme test against the real library on the home server.
import { randomBytes } from "node:crypto";
process.loadEnvFile("../../.env");
process.env.GAME_BUILDER = "luxor";
const { LuxorSandbox, stdoutText } = await import("@luxorai/sandbox");
const { planGame, customizeConfig } = await import("./src/lib/agents/linq-agent.ts");
const { gameBuilder } = await import("./src/lib/agents/luxor-agent.ts");
const { mergeConfig } = await import("./src/lib/library.ts");

const idea = process.argv[2] ?? "pigeon";
const headcount = Number(process.argv[3] ?? 1);
const home = await new LuxorSandbox().get(process.env.LUXOR_HOME_SESSION_ID!);
const q = await home.exec("bash", { args: ["-lc", `cd ~/gamenight-data && node -e "const {DatabaseSync}=require('node:sqlite'); const d=new DatabaseSync('gamenight.sqlite',{readOnly:true}); console.log(JSON.stringify(d.prepare('select id,title,style,mechanic,min_players,max_players,default_config,archive_path from templates where enabled=1').all()))"`], timeoutMs: 30_000 });
const rows = JSON.parse(stdoutText(q)) as { id: string; title: string; style: string; mechanic: string; min_players: number; max_players: number; default_config: string; archive_path: string }[];
console.log(`library: ${rows.length} templates`);

const t0 = Date.now();
const lap = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
const plan = await planGame({
  idea, headcount, recentTitles: [], localTime: "Sunday 3:00 PM", buildAllowed: true,
  catalog: rows.map((t) => ({ id: t.id, title: t.title, style: t.style, mechanic: t.mechanic, minPlayers: t.min_players, maxPlayers: t.max_players })),
});
lap(`plan: ${plan.mode} ${plan.templateId ?? ""} -> "${plan.title}" for ${plan.playerCount} (${plan.tokens} tokens)`);
if (plan.mode !== "reuse") { console.log("planner chose a fresh build; nothing to re-theme"); process.exit(0); }
const t = rows.find((r) => r.id === plan.templateId)!;
lap(`template: "${t.title}" | ${t.mechanic}`);
const custom = await customizeConfig({ defaultConfig: t.default_config, plan, idea });
const merged = mergeConfig(JSON.parse(t.default_config), JSON.parse(custom.configJson)) as Record<string, any>;
lap(`config written (${custom.tokens} tokens): title="${merged.title}" cast=${JSON.stringify(merged.cast).slice(0, 120)}`);
const archive = await home.readFile(t.archive_path);
const builder = await gameBuilder();
const built = await builder.deployTemplate!(archive, JSON.stringify(merged, null, 2), { roomId: `r_rt${Date.now()}`, roomKey: randomBytes(9).toString("base64url"), roomSecret: randomBytes(18).toString("base64url"), resultsUrl: `${process.env.PUBLIC_URL}/` }, (st, d) => lap(`${st}${d ? `: ${d}` : ""}`));
lap(`LIVE ${built.url}`);
const served = await (await fetch(`${built.url}/config.json`)).json() as Record<string, any>;
console.log(`served title: "${served.title}" | palette: ${JSON.stringify(served.palette)}`);
if (process.argv.includes("--keep")) console.log(`kept running: ${built.ref}`);
else { await builder.destroy(built.ref); lap("terminated"); }
