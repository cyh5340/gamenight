import { LuxorSandbox, stdoutText, stderrText } from "@luxorai/sandbox";
process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
const s = await new LuxorSandbox().get(process.env.LUXOR_HOME_SESSION_ID!);
const r = await s.exec("bash", { args: ["-lc", process.argv[2]!], user: process.argv[3] || undefined, timeoutMs: 60_000 });
console.log(stdoutText(r)); console.log(stderrText(r).slice(0, 2000));
