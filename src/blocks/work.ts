import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { requiredText, text, toStringList, words, type At } from "../format/fields.ts";
import type { WorkRequest } from "../protocol.ts";
import type { BlockDef, LoadContext, Loaded } from "./def.ts";

/**
 * The blocks that show a directory of work items, which is how board reads the mailroom's `state/work`.
 * Board never writes the directory. A block that names `actions=` lets the page change an item by running that
 * program, the directory's owner, with one verb from `WORK_VERBS`: `runWork` below.
 */

/** A list of work grouped by state: what is in review, what is active, the queue, and closed work. */
export interface Timeline {
  type: "timeline";
  title?: string;
  path: string;
  /** The program that changes an item, and any leading arguments, such as `../../../bin/task work`. The program resolves from the board file's directory. */
  actions?: string[];
}

/** The active and review items of a timeline directory, as rows with their task tab's headline. */
export interface Cards {
  type: "cards";
  title?: string;
  path: string;
  actions?: string[];
}

const fields = { path: requiredText, title: text, actions: words };

const build = ({ fields, text, at }: { fields: Record<string, string | string[]>; text: (k: string) => string | undefined; at: At }) => {
  const actions = fields.actions === undefined ? undefined : toStringList(fields.actions, "actions", at, true);
  if (actions?.length === 0) at("`actions` needs a program");
  return { title: text("title"), path: text("path")!, actions: actions?.length ? actions : undefined };
};

/** The program `actions=` names must exist, so a board that cannot run it is refused at `board ask`, like a missing path. */
function withActions<B extends Timeline | Cards>(block: B, baseDir: string, loaded: Loaded<B>): Loaded<B> {
  if (loaded.error || !block.actions) return loaded;
  const program = resolve(baseDir, block.actions[0]);
  return existsSync(program) ? loaded : { ...loaded, error: `no such program for actions: ${program}` };
}

function loadItems<B extends Timeline | Cards>(block: B, { baseDir }: Pick<LoadContext, "baseDir">): Loaded<B> {
  const all = readTimeline(block.path, baseDir);
  if (!all.ok) return { data: { timeline: all }, error: all.error };
  // Cards show the running work only.
  const items = block.type === "cards" ? all.items.filter((it) => it.state === "review" || it.state === "active") : all.items;
  return withActions(block, baseDir, { data: { timeline: { ok: true, items } } });
}

export const timeline: BlockDef<Timeline> = { fields, build, load: loadItems };

export const cards: BlockDef<Cards> = { fields, build, load: loadItems };

/**
 * A timeline directory holds one subdirectory per state, and one markdown file per item:
 *
 *   done/<id>.md  cancelled/<id>.md  review/<id>.md  active/<id>.md  queued/<NNN>-<id>.md
 *
 * A file is `# <title>`, `- key: value` header lines, then a free-form note. The number on a
 * queued file sets its place in the queue.
 */
export const TIMELINE_STATES = ["done", "cancelled", "review", "active", "queued"] as const;
export type TimelineState = (typeof TIMELINE_STATES)[number];

export interface TimelineItem {
  id: string;
  state: TimelineState;
  title: string;
  /** What the time column shows: a close date, "in review", "now", "paused", or nothing for the queue. */
  when: string;
  /** "you" for an item the user owns, "retro" for workflow friction, else its repo. */
  tag?: string;
  /** The `owner:` header as written: user, agent, or retro. */
  owner?: string;
  /** The hold reason, the result, or the cancel reason. */
  extra?: string;
  held: boolean;
  /** A review item's PR as the page labels it, such as "#17". */
  pr?: string;
  /** Set only when `pr:` is an http(s) URL: `repo:` names a mailroom repo, not a GitHub one, so a bare number has no URL. */
  prUrl?: string;
  /** On an active or review item, the board tab named by `task: <repo>/<handle>`: `<repo> <handle>`. */
  tab?: string;
  /** The `usage:` header, which the mailroom writes when a task finishes. */
  usage?: Usage;
  note: string;
}

export interface Usage {
  /** What the row shows: the cost, such as "~$6.54", or the whole line when it has no cost. */
  label: string;
  /** The total misses something, so the cost is a floor. */
  partial: boolean;
  line: string;
}

export type TimelineResult = { ok: true; items: TimelineItem[] } | { ok: false; error: string };

const HEADER = /^- ([A-Za-z][\w-]*): (.*)$/;

export function parseItem(text: string): { title: string; fields: Record<string, string>; note: string } {
  const lines = text.split(/\r?\n/);
  let title = "";
  if (lines[0]?.startsWith("# ")) title = lines.shift()!.slice(2).trim();
  const fields: Record<string, string> = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = HEADER.exec(lines[i]);
    if (m) fields[m[1]] = m[2].trim();
    else if (lines[i].trim() !== "") break;
  }
  return { title, fields, note: lines.slice(i).join("\n").trim() };
}

/** A close date as "MM-DD HH:MM": the year adds nothing to a list of recent work. */
const shortDate = (s = "") => s.replace(/^\d{4}-/, "");

export function readTimeline(path: string, baseDir: string): TimelineResult {
  const dir = resolve(baseDir, path);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, error: `no such directory: ${dir}` };
  try {
    const by = Object.fromEntries(TIMELINE_STATES.map((s) => [s, readState(dir, s)])) as Record<TimelineState, Read[]>;
    const closeDate = (r: Read) => r.fields.done ?? r.fields.cancelled ?? "";
    const closed = [...by.done, ...by.cancelled].sort((a, b) => closeDate(a).localeCompare(closeDate(b)));
    // An active item with no start date has not told us when it began, so it goes after the dated ones.
    const started = (r: Read) => r.fields.started ?? "\uffff";
    const review = by.review.sort((a, b) => (a.fields.review ?? "\uffff").localeCompare(b.fields.review ?? "\uffff") || a.id.localeCompare(b.id));
    const active = by.active.sort((a, b) => started(a).localeCompare(started(b)));
    const queued = by.queued.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return { ok: true, items: [...closed, ...review, ...active, ...queued].map(toItem) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

interface Read {
  id: string;
  state: TimelineState;
  order: number;
  title: string;
  fields: Record<string, string>;
  note: string;
}

function readState(dir: string, state: TimelineState): Read[] {
  const sub = join(dir, state);
  return (unlessGone(() => readdirSync(sub)) ?? [])
    .filter((f) => f.endsWith(".md"))
    .flatMap((f) => {
      const text = unlessGone(() => readFileSync(join(sub, f), "utf8"));
      if (text === undefined) return [];
      const stem = f.slice(0, -3);
      const num = state === "queued" ? /^(\d+)-(.+)$/.exec(stem) : null;
      return [{ id: num ? num[2] : stem, state, order: num ? Number(num[1]) : Infinity, ...parseItem(text) }];
    });
}

function unlessGone<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

function toItem(r: Read): TimelineItem {
  const open = r.state === "active" || r.state === "queued";
  const held = open && r.fields.held !== undefined;
  const when = held ? "paused" : r.state === "review" ? "in review" : r.state === "active" ? "now" : r.state === "queued" ? "" : shortDate(r.fields[r.state]);
  const extra = (held ? r.fields.held : undefined) || r.fields.result || r.fields.reason || undefined;
  return {
    id: r.id,
    state: r.state,
    title: r.title || r.id,
    when,
    tag: r.fields.owner === "user" ? "you" : r.fields.owner === "retro" ? "retro" : r.fields.repo || undefined,
    owner: r.fields.owner || undefined,
    extra,
    held,
    ...(r.state === "review" ? prOf(r.fields.pr) : {}),
    ...(r.state === "review" || r.state === "active" ? tabOf(r.fields.task) : {}),
    ...usageOf(r.fields.usage),
    note: r.note,
  };
}

function prOf(pr: string | undefined): { pr?: string; prUrl?: string } {
  if (!pr) return {};
  if (/^https?:\/\//i.test(pr)) {
    const n = /\/pull\/(\d+)/.exec(pr)?.[1];
    return { pr: n ? `#${n}` : "PR", prUrl: pr };
  }
  return { pr: /^\d+$/.test(pr) ? `#${pr}` : pr };
}

function tabOf(task: string | undefined): { tab?: string } {
  const m = /^([^/\s]+)\/([^/\s]+)$/.exec(task ?? "");
  return m ? { tab: `${m[1]} ${m[2]}` } : {};
}

/** Reads the mailroom's line: `<n> tokens (<n> cache reads), ~$X.XX at API prices read <date>`, then `; partial, <why>` when incomplete. */
function usageOf(line: string | undefined): { usage?: Usage } {
  if (!line) return {};
  const cost = /~\$\d[\d,]*(?:\.\d+)?/.exec(line)?.[0];
  return { usage: { label: cost ?? line, partial: /;\s*partial\b/.test(line), line } };
}

/**
 * What the page may ask the directory's owner to do, as `bin/task work` names its verbs. The server builds every
 * argument itself from a `WorkRequest`, so the page cannot pass a flag or a path.
 */
export const WORK_VERBS = ["cancel", "move", "title", "note", "hold", "unhold", "owner", "requeue"] as const;
export type WorkVerb = (typeof WORK_VERBS)[number];
export const WORK_OWNERS = ["user", "agent", "retro"] as const;

/** As `bin/task` checks it. An id also names a file, so nothing else may reach the program. */
const ITEM_ID = /^[a-z0-9][a-z0-9-]*$/;

/** A header line holds one line, so a hold reason, cancel reason, or title loses its line breaks. */
const oneLine = (s = "") => s.replace(/\s*\n\s*/g, " ").trim();

/** The arguments after the block's `actions=` for one request, or why the request is refused. */
export function workArgs(r: Partial<WorkRequest>): { args: string[] } | { error: string } {
  const { id } = r;
  const verb = WORK_VERBS.find((v) => v === r.verb);
  if (!verb) return { error: `unknown verb: ${r.verb}` };
  if (typeof id !== "string" || !ITEM_ID.test(id)) return { error: `not a work item id: ${id}` };
  const line = oneLine(r.text);
  const needText = (args: string[], what: string) => (line ? { args } : { error: `${verb} needs ${what}` });
  switch (verb) {
    case "cancel":
      return { args: ["cancel", id, ...(line ? [line] : [])] };
    case "move": {
      if (r.where !== "before" && r.where !== "after") return { error: `move needs where: before or after` };
      if (typeof r.other !== "string" || !ITEM_ID.test(r.other)) return { error: `not a work item id: ${r.other}` };
      return { args: ["move", id, `--${r.where}`, r.other] };
    }
    case "title":
      return needText(["title", id, line], "a title");
    case "hold":
      return needText(["hold", id, line], "a reason");
    case "note": {
      const note = r.text?.trim();
      return note ? { args: ["note", id, note] } : { error: "note needs text" };
    }
    case "owner":
      return WORK_OWNERS.includes(r.text as (typeof WORK_OWNERS)[number]) ? { args: ["owner", id, r.text!] } : { error: `owner must be ${WORK_OWNERS.join(", ")}` };
    case "unhold":
    case "requeue":
      return { args: [verb, id] };
  }
}

/** `bin/task` waits up to 5 s for the work lock, so this leaves it room to fail and say why. */
const WORK_TIMEOUT_MS = 15_000;

export type WorkResult = { ok: true } | { ok: false; status: number; error: string };

/**
 * Runs one request against a `timeline` or `cards` block: only on a queued or active item the block shows, and only through the
 * program its `actions=` names, with no shell. A failed run answers with what the program printed.
 */
export async function runWork(block: Timeline | Cards, baseDir: string, r: Partial<WorkRequest>): Promise<WorkResult> {
  if (!block.actions) return { ok: false, status: 400, error: "the block names no actions" };
  const built = workArgs(r);
  if ("error" in built) return { ok: false, status: 400, error: built.error };
  const loaded = loadItems(block, { baseDir });
  if (loaded.error) return { ok: false, status: 409, error: loaded.error };
  const items = loaded.data?.timeline?.ok ? loaded.data.timeline.items : [];
  const item = items.find((it) => it.id === r.id);
  if (!item) return { ok: false, status: 409, error: `the block does not show ${r.id}` };
  // As on the page: closed and review items take no action. A paused item is still queued or active.
  if (item.state !== "queued" && item.state !== "active") return { ok: false, status: 409, error: `${r.id} is not queued or active` };
  const queued = (id?: string) => items.some((it) => it.id === id && it.state === "queued");
  if (r.verb === "move" && !(queued(r.id) && queued(r.other))) return { ok: false, status: 409, error: "move takes two queued items the block shows" };
  const [program, ...lead] = block.actions as [string, ...string[]];
  return new Promise((done) => {
    const child = execFile(resolve(baseDir, program), [...lead, ...built.args], { cwd: baseDir, timeout: WORK_TIMEOUT_MS }, (e, stdout, stderr) => {
      if (!e) return done({ ok: true });
      done({ ok: false, status: 422, error: String(stderr).trim() || String(stdout).trim() || e.message });
    });
    // `bin/task work add` reads a note from stdin when it is not a terminal. No verb here does, but an open pipe would hang one that did.
    child.stdin?.end();
  });
}
