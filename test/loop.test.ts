import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { checkFile } from "../src/check.ts";
import { buildView, type ViewSegment } from "../src/model.ts";
import { ack, readAnswers, registerBoard, sendQueued, setQueued, listBoards, endSession } from "../src/store.ts";

const fence = "```";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inbox-test-"));
  process.env.INBOX_HOME = join(dir, "state");
});

const blockSeg = (id: string) => {
  const segs = buildView().sessions.flatMap((s) => s.boards.flatMap((b) => b.segments));
  return segs.find((s) => s.kind === "block" && s.block.id === id) as Extract<ViewSegment, { kind: "block" }>;
};

describe("check", () => {
  it("reports broken pointers but accepts good ones", () => {
    writeFileSync(join(dir, "real.txt"), "one\ntwo\nthree\n");
    const board = join(dir, "board.md");
    writeFileSync(board, [`${fence}file path=real.txt lines=2-3`, fence, `${fence}file path=nope.txt`, fence, `${fence}diff range=main`, fence].join("\n"));
    const messages = checkFile(board).issues.map((i) => `${i.line}: ${i.message}`);
    expect(messages).toEqual([expect.stringMatching(/^3: no such file/), expect.stringMatching(/^5: not a git repository/)]);
  });

  it("resolves a diff in a git repo and rejects a bad range", () => {
    const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "a\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
    writeFileSync(join(dir, "a.txt"), "b\n");
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}diff\n${fence}\n${fence}diff range=no-such-ref\n${fence}\n`);
    const issues = checkFile(board).issues;
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/git diff no-such-ref failed/);
  });
});

describe("answer loop", () => {
  it("goes open → queued → sent → applied, and reopens when the block changes", () => {
    const board = join(dir, "board.md");
    const write = (q: string) => writeFileSync(board, `# B\n\n${fence}decision id=d\nquestion: ${q}\noptions:\n  - a: A\n  - b: B\n${fence}\n`);
    write("Pick one?");
    const entry = registerBoard(board, "s1", dir);

    expect(blockSeg("d").state).toBe("open");
    setQueued({ board: entry.id, block: "d", value: "a", note: "because", hash: blockSeg("d").block.hash, queuedAt: "" });
    expect(blockSeg("d").state).toBe("queued");

    const sent = sendQueued(listBoards(), new Map([[`${entry.id}/d`, "decision"]]));
    expect(sent).toHaveLength(1);
    expect(readAnswers("s1")).toMatchObject([{ block: "d", value: "a", note: "because", type: "decision", session: "s1" }]);
    expect(blockSeg("d").state).toBe("sent");

    ack([sent[0].id]);
    expect(blockSeg("d").state).toBe("applied");

    write("Pick one, reworded?");
    const seg = blockSeg("d");
    expect(seg.state).toBe("changed");
    expect(seg.answer?.value).toBe("a");
  });

  it("keeps a reply from reopening an answered block", () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\n${fence}\n`);
    const entry = registerBoard(board, "s1", dir);
    setQueued({ board: entry.id, block: "q", value: "x", hash: blockSeg("q").block.hash, queuedAt: "" });
    sendQueued(listBoards(), new Map());
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\nreplies:\n  - Got it\n${fence}\n`);
    expect(blockSeg("q").state).toBe("sent");
  });

  it("marks a session ended", () => {
    const board = join(dir, "board.md");
    writeFileSync(board, `${fence}question id=q\nquestion: Why?\n${fence}\n`);
    registerBoard(board, "s1", dir);
    registerBoard(join(dir, "other.md"), "s2", dir, 999_999_999);
    endSession("s1");
    const v = buildView();
    expect(v.sessions.map((s) => [s.session, s.ended])).toEqual([
      ["s1", true],
      ["s2", true],
    ]);
    expect(v.sessions[1].boards[0].missing).toBe(true);
  });
});
