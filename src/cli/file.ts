import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fail, type Command } from "./command.ts";
import { removeBlocks, setHeadline } from "../format/edit.ts";
import { scanBoard } from "../format/parse.ts";

/** `board remove` and `board headline`: the edits a session makes to its board file through the CLI. `board ack --outcome` is the third. */

export const remove: Command = ({ args }) => {
  const [file, ...rest] = args;
  const blocks = [...new Set(rest)];
  if (!file || !blocks.length) return fail("usage: board remove <file.md> <block-id>...");
  let out: string;
  try {
    out = removeBlocks(readFileSync(file, "utf8"), blocks);
  } catch (e) {
    return fail(`${file}: ${(e as Error).message}; nothing removed`);
  }
  writeFileSync(file, out);
  console.log(`removed ${blocks.join(", ")} from ${basename(file)}`);
  if (!scanBoard(out).some((s) => s.kind === "block")) console.log(`No blocks left. Run \`board dismiss ${file}\` when the board is done.`);
};

export const headline: Command = ({ args }) => {
  const [file, ...words] = args;
  if (!file || !words.length) return fail("usage: board headline <file.md> <text>");
  try {
    writeFileSync(file, setHeadline(readFileSync(file, "utf8"), words.join(" ")));
  } catch (e) {
    return fail(`${file}: ${(e as Error).message}; nothing written`);
  }
  console.log(`set the headline of ${basename(file)}`);
};
