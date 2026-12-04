import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { requiredText, text } from "../format/fields.ts";
import type { BlockDef } from "./def.ts";

/**
 * The blocks that show a directory of work items, which is how board reads the mailroom's `state/work`.
 * Board only reads the directory. A change to an item goes through the directory's owner, never a write from here.
 */

/** A rail of closed work, then what is in review, what is active, and the queue. */
export interface Timeline {
  type: "timeline";
  title?: string;
  path: string;
}

/** The active and review items of a timeline directory, as cards with their task tab's headline. */
export interface Cards {
  type: "cards";
  title?: string;
  path: string;
}

const fields = { path: requiredText, title: text };

export const timeline: BlockDef<Timeline> = {
  fields,
  build: ({ text }) => ({ title: text("title"), path: text("path")! }),
  load(block, { baseDir }) {
    const timeline = readTimeline(block.path, baseDir);
    return { data: { timeline }, error: timeline.ok ? undefined : timeline.error };
  },
};

export const cards: BlockDef<Cards> = {
  fields,
  build: ({ text }) => ({ title: text("title"), path: text("path")! }),
  load(block, { baseDir }) {
    const all = readTimeline(block.path, baseDir);
    if (!all.ok) return { data: { timeline: all }, error: all.error };
    return { data: { timeline: { ok: true, items: all.items.filter((it) => it.state === "review" || it.state === "active") } } };
  },
};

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

/** A close date as "MM-DD HH:MM": the year adds nothing to a rail of recent work. */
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
