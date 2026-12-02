import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * A timeline directory holds one subdirectory per state, and one markdown file per item:
 *
 *   done/<id>.md  cancelled/<id>.md  active/<id>.md  queued/<NNN>-<id>.md
 *
 * A file is `# <title>`, `- key: value` header lines, then a free-form note. The number on a
 * queued file sets its place in the queue. Board only reads the directory.
 */
export const TIMELINE_STATES = ["done", "cancelled", "active", "queued"] as const;
export type TimelineState = (typeof TIMELINE_STATES)[number];

export interface TimelineItem {
  id: string;
  state: TimelineState;
  title: string;
  /** What the time column shows: a close date, "now", "paused", or nothing for the queue. */
  when: string;
  /** "you" for an item the user owns, else its repo. */
  tag?: string;
  /** The hold reason, the result, or the cancel reason. */
  extra?: string;
  held: boolean;
  note: string;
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
    const active = by.active.sort((a, b) => started(a).localeCompare(started(b)));
    const queued = by.queued.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return { ok: true, items: [...closed, ...active, ...queued].map(toItem) };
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
  const when = held ? "paused" : r.state === "active" ? "now" : r.state === "queued" ? "" : shortDate(r.fields[r.state]);
  const extra = (held ? r.fields.held : undefined) || r.fields.result || r.fields.reason || undefined;
  return {
    id: r.id,
    state: r.state,
    title: r.title || r.id,
    when,
    tag: r.fields.owner === "user" ? "you" : r.fields.repo || undefined,
    extra,
    held,
    note: r.note,
  };
}
