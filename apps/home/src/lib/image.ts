// The VM image (Luxor snapshot) every chat VM starts from: Node + Codex + the starter kit
// (scripts/build-builder-snapshot.ts) plus every library game, ready to run, under
// /home/tenki/library/<template id>-<content hash>/. A re-theme then just copies a folder.
//
// When the library has games the image doesn't (new hand-built games after a deploy, or a game
// an agent built or adapted for someone), bakeImageIfNeeded makes a new image with them and
// every chat VM created afterwards starts from it. Existing chat VMs keep their image; games
// missing from it are uploaded from the home server instead (slower, same result).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { config } from "./config";
import { db, getSetting, setSetting, type TemplateRow } from "./db";
import { KIT_DIR } from "./agents/contract";

export const LIBRARY_VM_DIR = "/home/tenki/library";
/** At most one bake per this long (a burst of new games is baked together). */
const BAKE_EVERY_MS = Number(process.env.IMAGE_BAKE_EVERY_MS || 30 * 60_000);
/** After a failed bake, wait this long before trying again. */
const BAKE_RETRY_MS = 6 * 60 * 60_000;

/**
 * The base image (ROOM_SNAPSHOT_ID, from scripts/build-builder-snapshot.ts) was rebuilt: forget
 * the images baked on top of the old one, so everything is baked again on the new base.
 */
export function resetImageIfBaseChanged(): void {
  const base = process.env.ROOM_SNAPSHOT_ID ?? "";
  if (getSetting("image_base") === base) return;
  if (getSetting("room_snapshot_id")) console.log(`[image] base image changed to ${base || "(none)"}; re-baking the library on it`);
  db().prepare("DELETE FROM settings WHERE key IN ('room_snapshot_id', 'image_baked_at', 'image_bake_failed_at')").run();
  db().prepare("UPDATE templates SET baked_hash = NULL").run();
  setSetting("image_base", base);
}

export function currentSnapshotId(): string {
  const id = getSetting("room_snapshot_id") || process.env.ROOM_SNAPSHOT_ID;
  if (!id) throw new Error("ROOM_SNAPSHOT_ID is not set (run scripts/build-builder-snapshot.ts)");
  return id;
}

/** Folder of a template inside an image. Includes the content hash, so a stale copy never matches. */
export function bakedPath(t: Pick<TemplateRow, "id" | "archive_hash">): string | null {
  return t.archive_hash ? `${LIBRARY_VM_DIR}/${t.id}-${t.archive_hash.slice(0, 12)}` : null;
}

function ensureHash(t: TemplateRow): TemplateRow {
  if (t.archive_hash) return t;
  const hash = createHash("sha256").update(readFileSync(t.archive_path)).digest("hex");
  db().prepare("UPDATE templates SET archive_hash = ? WHERE id = ?").run(hash, t.id);
  return { ...t, archive_hash: hash };
}

export function unbakedTemplates(): TemplateRow[] {
  return (db().prepare("SELECT * FROM templates WHERE enabled = 1 AND (baked_hash IS NULL OR archive_hash IS NULL OR baked_hash != archive_hash)").all() as unknown as TemplateRow[]).map(ensureHash);
}

let baking = false;

/**
 * Makes a new image when the library has games the current image doesn't. Costs a few minutes
 * of one small VM plus the new snapshot's storage. Returns the new snapshot id, or null if
 * nothing was needed (or it isn't time yet).
 */
export async function bakeImageIfNeeded(now = Date.now()): Promise<string | null> {
  if (process.env.GAME_BUILDER !== "luxor" || process.env.IMAGE_BAKE === "off" || baking) return null;
  const todo = unbakedTemplates();
  if (todo.length === 0) return null;
  if (now - Number(getSetting("image_baked_at") ?? 0) < BAKE_EVERY_MS) return null;
  if (now - Number(getSetting("image_bake_failed_at") ?? 0) < BAKE_RETRY_MS) return null;

  baking = true;
  const { LuxorSandbox, stdoutText, stderrText } = await import("@luxorai/sandbox");
  const luxor = new LuxorSandbox();
  const base = currentSnapshotId();
  let session: Awaited<ReturnType<typeof luxor.createAndWait>> | null = null;
  try {
    console.log(`[image] baking ${todo.length} game(s) into a new image from ${base}: ${todo.map((t) => t.id).join(", ")}`);
    // Snapshots restore at the size they were taken at: take it at the chat VM size.
    session = await luxor.createAndWait({
      name: "gamenight-image-bake",
      snapshotId: base,
      cpuCores: config.gameCpu,
      memoryMb: config.gameMemoryMb,
      maxDurationMs: 30 * 60_000,
      tags: ["gamenight", "image-bake"],
    });
    const run = async (script: string) => {
      const res = await session!.exec("bash", { args: ["-lc", script], timeoutMs: 120_000, maxOutputBytes: 100_000 });
      if (res.exitCode !== 0) throw new Error(`${script.slice(0, 100)}: ${`${stdoutText(res)}\n${stderrText(res)}`.trim().slice(-800)}`);
      return stdoutText(res);
    };
    await run(`mkdir -p ${LIBRARY_VM_DIR} /home/tenki/bake`);
    for (const t of todo) {
      const dir = bakedPath(t)!;
      await session.writeFile(`/home/tenki/bake/${t.id}.tgz`, readFileSync(t.archive_path));
      // node_modules is shared with the kit (a symlink; `cp -r` keeps it a symlink when deployed).
      await run(`rm -rf ${dir} && mkdir -p ${dir} && tar -xzf /home/tenki/bake/${t.id}.tgz -C ${dir} && rm -rf ${dir}/node_modules && ln -s ${KIT_DIR}/node_modules ${dir}/node_modules && test -f ${dir}/server.js`);
    }
    // Drop folders of games that were retired or replaced by a newer version.
    const keep = (db().prepare("SELECT * FROM templates WHERE enabled = 1").all() as unknown as TemplateRow[]).map(ensureHash).map((t) => bakedPath(t)!.split("/").pop());
    await run(`cd ${LIBRARY_VM_DIR} && for d in *; do case " ${keep.join(" ")} " in *" $d "*) ;; *) rm -rf "$d" ;; esac; done; rm -rf /home/tenki/bake; sync; ls ${LIBRARY_VM_DIR} | wc -l`);

    const snap = await luxor.createSnapshotAndWait(session.id, { name: `gamenight-image-${new Date(now).toISOString().slice(0, 16).replace(/[:T]/g, "")}` });
    setSetting("room_snapshot_id", snap.id);
    setSetting("image_baked_at", String(now));
    // Old images aren't deleted: Luxor's docs don't say whether chat VMs created from a
    // snapshot still need it (they may resume from it). Listed here for manual cleanup.
    // TODO: delete superseded images once Luxor confirms that's safe for VMs made from them.
    const previous = JSON.parse(getSetting("previous_snapshot_ids") ?? "[]") as string[];
    setSetting("previous_snapshot_ids", JSON.stringify([...previous, base].slice(-20)));
    const mark = db().prepare("UPDATE templates SET baked_hash = archive_hash WHERE id = ?");
    for (const t of todo) mark.run(t.id);
    console.log(`[image] new image ${snap.id} with ${todo.length} new game(s)`);
    return snap.id;
  } catch (e) {
    setSetting("image_bake_failed_at", String(now));
    console.error("[image] bake failed", e);
    return null;
  } finally {
    await session?.close().catch(() => {});
    baking = false;
  }
}
