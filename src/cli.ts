import { parseArguments, type Command } from "./cli/command.ts";

const HELP = `board: a decision board for agent sessions

  board ask <file.md> [--tab <name>] [--open]
                                 check a board and post it to the page as its own tab
  board check <file.md>          check a board without posting it
  board wait [--timeout 30m]     block until new answers arrive, print them, exit
  board ack <id> [--outcome <text>]... | --all
                                 mark answers applied; each --outcome writes what the
                                 answer before it settled into its block (a message
                                 keeps none)
  board remove <file.md> <block-id>...
                                 delete blocks from a board file
  board headline <file.md> <text>
                                 set what the board's session is doing now
  board status [--all]           list this session's boards and block states
  board end                      mark this session ended
  board stop-hook                the plugin's Stop hook: reads the hook's JSON on stdin
  board prompt-hook              the plugin's UserPromptSubmit hook: marks the session working
  board dismiss <file.md>        remove a board from the page
  board serve                    run the server (ask starts it when needed)

Session: --session <id>, BOARD_SESSION, or CLAUDE_CODE_SESSION_ID.
State: BOARD_HOME, default \${XDG_STATE_HOME:-~/.local/state}/board. Port: BOARD_PORT, default 4477.`;

/**
 * Each command's module, loaded only when the command runs, so the Stop hook and `board wait` start without the
 * server or the checker. Agents and the Stop hook depend on every name, flag, and output line
 * here: `skills/board/SKILL.md` documents them, and `HELP` above lists them.
 */
const COMMANDS: Record<string, () => Promise<Command>> = {
  ask: async () => (await import("./cli/post.ts")).ask,
  check: async () => (await import("./cli/post.ts")).check,
  wait: async () => (await import("./cli/answers.ts")).wait,
  ack: async () => (await import("./cli/answers.ts")).ack,
  "stop-hook": async () => (await import("./cli/hooks.ts")).stopHook,
  "prompt-hook": async () => (await import("./cli/hooks.ts")).promptHook,
  remove: async () => (await import("./cli/file.ts")).remove,
  headline: async () => (await import("./cli/file.ts")).headline,
  status: async () => (await import("./cli/session.ts")).status,
  end: async () => (await import("./cli/session.ts")).end,
  dismiss: async () => (await import("./cli/session.ts")).dismiss,
  serve: async () => (await import("./cli/server-control.ts")).serveCommand,
};

async function main(argv: string[]) {
  const { values, positionals, tokens = [] } = parseArguments(argv);
  const [cmd, ...args] = positionals;
  const load = cmd !== undefined && Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : undefined;
  if (!load) {
    console.log(HELP);
    if (cmd && !values.help) process.exitCode = 1;
    return;
  }
  await (await load())({ args, values, tokens });
}

main(process.argv.slice(2)).catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
