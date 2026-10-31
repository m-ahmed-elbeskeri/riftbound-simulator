/** The HTTP face of the deck builder page: `/api/builder/...`, mounted by `server.ts`. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BuilderError, checkDeck, checkSwaps, legendOptions, listDecks, loadDeck, parseSpec, poolFor, saveDeck } from "./builder-rules.js";
import { EFFORTS, JobManager, ROUGH_NOTE, pilotOptions } from "./jobs.js";
import type { JobRequest } from "./jobs.js";

let manager: JobManager | null = null;
export const jobManager = (): JobManager => (manager ??= new JobManager());

export interface ApiReply {
  status: number;
  body: unknown;
}

/** Answers one request. Anything the person can fix comes back as a `BuilderError`'s message. */
export async function builderApi(method: string, path: string, query: URLSearchParams, data: Record<string, unknown>): Promise<ApiReply> {
  try {
    return { status: 200, body: await route(method, path, query, data) };
  } catch (err) {
    if (err instanceof BuilderError) return { status: err.status, body: { error: err.message, details: err.details } };
    throw err;
  }
}

async function route(method: string, path: string, query: URLSearchParams, data: Record<string, unknown>): Promise<unknown> {
  const post = method === "POST";
  if (path === "/api/builder/options" && !post) {
    return { legends: legendOptions(), pilots: pilotOptions(), efforts: EFFORTS, note: ROUGH_NOTE };
  }
  if (path === "/api/builder/pool" && !post) return poolFor(query.get("legend") ?? "");
  if (path === "/api/builder/decks" && !post) return listDecks();
  if (path === "/api/builder/deck" && !post) return loadDeck(query.get("ref") ?? "");
  if (path === "/api/builder/check" && post) return checkDeck(parseSpec(data.spec));
  if (path === "/api/builder/swaps" && post) {
    const swaps = (data.swaps ?? []) as [string, string][];
    const champion = typeof data.champion === "string" && data.champion !== "" ? data.champion : undefined;
    return checkSwaps(parseSpec(data.spec), swaps, champion);
  }
  if (path === "/api/builder/parse" && post) {
    let raw: unknown;
    try {
      raw = JSON.parse(String(data.text ?? ""));
    } catch {
      throw new BuilderError(400, "That is not valid JSON.");
    }
    return parseSpec(raw);
  }
  if (path === "/api/builder/save" && post) return saveDeck(parseSpec(data.spec), data.overwrite === true);
  if (path === "/api/builder/jobs") {
    if (post) return jobManager().submit(data as JobRequest);
    return jobManager().list();
  }
  const job = path.match(/^\/api\/builder\/jobs\/([^/]+)(\/cancel|\/report)?$/);
  if (job !== null) {
    const id = decodeURIComponent(job[1]!);
    if (job[2] === "/cancel" && post) return jobManager().cancel(id);
    if (job[2] === "/report" && !post) {
      jobManager().get(id);
      const file = join("runs", id, "report.md");
      return { report: existsSync(file) ? readFileSync(file, "utf8") : null };
    }
    if (job[2] === undefined && !post) return jobManager().get(id);
  }
  throw new BuilderError(404, "not found");
}
