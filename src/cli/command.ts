import { parseArgs } from "node:util";

/** What every command module shares: the flags, the shape of an invocation, and how a command fails. */

/** Every flag any command takes. A command reads the ones it knows. */
const OPTIONS = {
  outcome: { type: "string", multiple: true },
  session: { type: "string" },
  open: { type: "boolean" },
  tab: { type: "string" },
  all: { type: "boolean" },
  timeout: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

export const parseArguments = (argv: string[]) => parseArgs({ args: argv, allowPositionals: true, tokens: true, options: OPTIONS });
type Parsed = ReturnType<typeof parseArguments>;

export interface Invocation {
  /** The positionals after the command's name. */
  args: string[];
  values: Parsed["values"];
  tokens: NonNullable<Parsed["tokens"]>;
}

export type Command = (inv: Invocation) => void | Promise<void>;

/** Prints a command's error and makes the process exit 1. */
export function fail(msg: string) {
  console.error(msg);
  process.exitCode = 1;
}
