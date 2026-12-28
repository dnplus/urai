import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, lstatSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { COLLECTOR_SCRIPT_SHA256 } from "../lib/collector-script-hash.ts";
import { submissionSchema } from "../lib/contract.ts";
import { toReport } from "../lib/assessment.ts";
import copy from "../lib/collector-copy.json" with { type: "json" };

const script = "public/collector/collect.py";
const fixture = "tests/fixtures/collector-logs";
const token = "ab".repeat(32);
const session = "00000000-0000-4000-8000-0000000000aa";

function scanHome() {
  const home = mkdtempSync(join(tmpdir(), "collector-home-"));
  cpSync(fixture, home, { recursive: true });
  utimesSync(join(home, ".claude/projects/demo/stale.jsonl"), new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
  utimesSync(join(home, ".cursor/projects/demo/agent-transcripts/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl"), new Date("2026-10-11T00:00:00Z"), new Date("2026-10-11T00:00:00Z"));
  for (const id of ["cccccccc-cccc-4ccc-8ddd-eeeeeeeeeeee", "dddddddd-dddd-4ccc-8ddd-eeeeeeeeeeee"]) {
    utimesSync(join(home, ".cursor/projects/demo/agent-transcripts", id, `${id}.jsonl`), new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
  }
  const outside = join(home, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "note.jsonl"), [
    '{"type":"user","timestamp":"2026-10-03T02:00:00Z","origin":{"kind":"human"},"message":{"role":"user","content":"Linked user one"}}',
    '{"type":"user","timestamp":"2026-10-04T03:00:00Z","origin":{"kind":"human"},"message":{"role":"user","content":"Linked user two"}}',
    '{"type":"assistant","timestamp":"2026-10-04T03:05:00Z","message":{"role":"assistant","content":"Linked reply"}}',
    "",
  ].join("\n"));
  symlinkSync(join(outside, "note.jsonl"), join(home, ".claude/projects/demo/linked.jsonl"));
  mkdirSync(join(outside, "dir"));
  writeFileSync(join(outside, "dir/extra.jsonl"), readFileSync(join(outside, "note.jsonl")));
  symlinkSync(join(outside, "dir"), join(home, ".claude/projects/linked-dir"));
  const skip = new Set([
    join(home, ".claude/projects/demo/stale.jsonl"),
    join(home, ".cursor/projects/demo/agent-transcripts/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee/bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl"),
    join(home, ".cursor/projects/demo/agent-transcripts/cccccccc-cccc-4ccc-8ddd-eeeeeeeeeeee/cccccccc-cccc-4ccc-8ddd-eeeeeeeeeeee.jsonl"),
    join(home, ".cursor/projects/demo/agent-transcripts/dddddddd-dddd-4ccc-8ddd-eeeeeeeeeeee/dddddddd-dddd-4ccc-8ddd-eeeeeeeeeeee.jsonl"),
  ]);
  touchTree(home, new Date("2026-10-03T04:00:00Z"), skip);
  return home;
}

function touchTree(root: string, when: Date, skip: Set<string>) {
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) touchTree(path, when, skip);
    else if (!skip.has(path)) utimesSync(path, when, when);
  }
}

test("scan digest counts fixture logs, keeps agent turns, and drops secrets and out-of-window lines", async () => {
  const home = scanHome();
  const out = join(home, "digest.json");
  const result = await run([
    "scan",
    "--from", "2026-09-30T16:00:00Z",
    "--to", "2026-10-10T16:00:00Z",
    "--tz", "Asia/Taipei",
    "--sources", "codex,claude-code,antigravity,cursor,other",
    "--tokscale", "off",
    "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.includes("ada@example.com"), false);
  assert.match(result.stdout, /candidates=6\nfiles_read=8\ncandidates_by_client codex=1 claude-code=1 antigravity=0 cursor=1 other=3\n/);
  assert.equal(statSync(out).mode & 0o777, 0o600);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.window, { from: "2026-09-30T16:00:00Z", to: "2026-10-10T16:00:00Z", timeZone: "Asia/Taipei" });
  assert.deepEqual(digest.observedPeriod, { from: "2026-10-03", to: "2026-10-04" });
  assert.deepEqual(digest.coverage, {
    scope: "partial",
    sources: ["codex", "claude-code", "cursor", "other"],
    gaps: ["web_history_unavailable", "no_artifact_inspection", "no_tokscale", "unattributed_runs", "other_sources_missing"],
    sampledSessions: 8,
  });
  assert.deepEqual(digest.metrics, {
    humanSessions: null,
    automatedSessions: null,
    subagentSessions: null,
    userMessages: null,
    inputTokens: null,
    outputTokens: null,
    tokenSource: "unavailable",
    modelUsage: [],
    modelUsageUnit: "unknown",
    mostUsedModelFamily: "unknown",
    mostUsedClient: "unknown",
  });
  assert.deepEqual(digest.systemEvidence, {
    automationSessions: 0,
    subagentSessions: 2,
    automationSpanDays: null,
    assetWriteSessions: 0,
    assetReuseSessions: 0,
    assetMaintainedAfterAutomation: null,
    gearKinds: 0,
    filesScanned: 5,
    filesListed: 5,
  });
  assert.equal(digest.candidates.length, 6);
  assert.deepEqual(digest.candidates[2], {
    ref: "C03",
    client: "claude-code",
    date: "2026-10-03",
    turns: [
      { n: 1, role: "user", kind: "message", text: "Email [email] lives at [path] and uses [secret] for [link]" },
      { n: 2, role: "user", kind: "message", text: "Please also check the other case." },
      { n: 3, role: "agent", kind: "message", text: "Shipped the patch after checking the failing test." },
    ],
  });
  assert.deepEqual(digest.candidates[4].turns[3], { n: 4, role: "agent", kind: "tool", text: "Shell" });
  assert.deepEqual(digest.candidates.map((candidate: { ref: string; client: string }) => [candidate.ref, candidate.client]), [
    ["C01", "codex"],
    ["C02", "other"],
    ["C03", "claude-code"],
    ["C04", "other"],
    ["C05", "cursor"],
    ["C06", "other"],
  ]);
  assert.equal(digest.candidates[5].turns[0].text, "Hermes user one");
  assert.equal(digest.candidates[3].turns[0].text, "OpenCode user one");
  assert.equal(digest.candidates[0].turns[0].text, "Codex user one");
  assert.equal(digest.candidates[1].turns[0].text, "Grok user one");
  for (const candidate of digest.candidates) assert.equal(candidate.turns.some((turn: { role: string }) => turn.role === "agent"), true);
  const raw = readFileSync(out, "utf8");
  for (const secret of ["ada@example.com", "/Users/ada", "abcdefghijklmnop", "https://example.com", "This line is outside the window.", "Codex outside", "OpenCode outside", "Hermes outside", "Stale mtime", "Linked user", "Untimed cursor", "Subagent user"]) {
    assert.equal(raw.includes(secret), false, secret);
  }
  rmSync(home, { recursive: true, force: true });
});

function setFileTimes(path: string, birthIso: string, mtimeIso: string) {
  const birth = Math.floor(new Date(birthIso).getTime() / 1000);
  const mtime = new Date(mtimeIso);
  utimesSync(path, mtime, mtime);
  execFileSync("python3", ["-c", `
import ctypes, ctypes.util, os, sys
libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
class AttrList(ctypes.Structure):
    _fields_ = [("bitmapcount", ctypes.c_ushort), ("reserved", ctypes.c_ushort), ("commonattr", ctypes.c_uint), ("volattr", ctypes.c_uint), ("dirattr", ctypes.c_uint), ("fileattr", ctypes.c_uint), ("forkattr", ctypes.c_uint)]
class TimeSpec(ctypes.Structure):
    _fields_ = [("tv_sec", ctypes.c_long), ("tv_nsec", ctypes.c_long)]
attr = AttrList()
attr.bitmapcount = 5
attr.commonattr = 0x00000200
times = TimeSpec(int(sys.argv[1]), 0)
if libc.setattrlist(os.fsencode(sys.argv[2]), ctypes.byref(attr), ctypes.byref(times), ctypes.sizeof(times), 0) != 0:
    err = ctypes.get_errno()
    raise OSError(err, os.strerror(err), sys.argv[2])
`, String(birth), path], { stdio: "pipe" });
}

test("cursor samples an untimed file only when creation and mtime are both inside the window", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-cursor-"));
  const insideId = "cccccccc-cccc-4ccc-8ddd-eeeeeeeeeeee";
  const outsideId = "dddddddd-dddd-4ccc-8ddd-eeeeeeeeeeee";
  const earlyId = "eeeeeeee-eeee-4ccc-8ddd-ffffffffffff";
  for (const id of [insideId, outsideId]) {
    const dir = join(home, ".cursor/projects/demo/agent-transcripts", id);
    mkdirSync(dir, { recursive: true });
    cpSync(join(fixture, ".cursor/projects/demo/agent-transcripts", id, `${id}.jsonl`), join(dir, `${id}.jsonl`));
  }
  const earlyDir = join(home, ".cursor/projects/demo/agent-transcripts", earlyId);
  mkdirSync(earlyDir, { recursive: true });
  cpSync(join(fixture, ".cursor/projects/demo/agent-transcripts", outsideId, `${outsideId}.jsonl`), join(earlyDir, `${earlyId}.jsonl`));
  const inside = join(home, ".cursor/projects/demo/agent-transcripts", insideId, `${insideId}.jsonl`);
  const outside = join(home, ".cursor/projects/demo/agent-transcripts", outsideId, `${outsideId}.jsonl`);
  const early = join(earlyDir, `${earlyId}.jsonl`);
  setFileTimes(inside, "2026-10-03T02:00:00Z", "2026-10-04T03:00:00Z");
  setFileTimes(outside, "2026-10-03T02:00:00Z", "2026-10-11T00:00:00Z");
  setFileTimes(early, "2026-09-01T00:00:00Z", "2026-10-03T04:00:00Z");
  const out = join(home, "digest.json");
  const result = await run([
    "scan",
    "--from", "2026-09-30T16:00:00Z",
    "--to", "2026-10-10T16:00:00Z",
    "--tz", "Asia/Taipei",
    "--sources", "cursor",
    "--tokscale", "off",
    "--out", out,
  ], home, "");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /candidates=1\nfiles_read=2\ncandidates_by_client cursor=1\n/);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.observedPeriod, { from: "2026-10-03", to: "2026-10-03" });
  assert.deepEqual(digest.coverage, {
    scope: "partial",
    sources: ["cursor"],
    gaps: ["web_history_unavailable", "no_artifact_inspection", "no_tokscale", "unattributed_runs"],
    sampledSessions: 2,
  });
  assert.deepEqual(digest.metrics, {
    humanSessions: null,
    automatedSessions: null,
    subagentSessions: null,
    userMessages: null,
    inputTokens: null,
    outputTokens: null,
    tokenSource: "unavailable",
    modelUsage: [],
    modelUsageUnit: "unknown",
    mostUsedModelFamily: "unknown",
    mostUsedClient: "cursor",
  });
  assert.deepEqual(digest.candidates, [{
    ref: "C01",
    client: "cursor",
    date: "2026-10-03",
    turns: [
      { n: 1, role: "user", kind: "message", text: "Cursor file user one" },
      { n: 2, role: "user", kind: "message", text: "Cursor file user two" },
      { n: 3, role: "agent", kind: "message", text: "Cursor file agent" },
    ],
  }]);
  const raw = readFileSync(out, "utf8");
  assert.equal(raw.includes("Cursor file kept out"), false);
  rmSync(home, { recursive: true, force: true });
});

test("served collector script hash matches the checked-in constant", () => {
  const digest = createHash("sha256").update(readFileSync(script)).digest("hex");
  assert.equal(COLLECTOR_SCRIPT_SHA256, digest);
});

function listen(codes: number[]) {
  const requests: { url: string; auth: string | undefined; key: string | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      requests.push({
        url: request.url ?? "",
        auth: request.headers.authorization,
        key: request.headers["idempotency-key"] as string | undefined,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const code = codes[Math.min(requests.length, codes.length) - 1];
      response.writeHead(code, code === 302 ? { location: "https://evil.example/collect" } : { "content-type": "application/json" });
      response.end(code === 201 || code === 200 ? JSON.stringify({ accepted: true, duplicate: code === 200 }) : "");
    });
  });
  return new Promise<{ server: typeof server; requests: typeof requests; port: number }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("missing port");
      resolve({ server, requests, port: address.port });
    });
  });
}

function run(args: string[], home: string, input = token + "\n", env: Record<string, string> = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const worker = new Worker(`
      import { spawnSync } from "node:child_process";
      import { parentPort, workerData } from "node:worker_threads";
      const result = spawnSync("python3", workerData.args, { cwd: workerData.cwd, env: workerData.env, encoding: "utf8", input: workerData.input });
      parentPort.postMessage({ status: result.status, stdout: result.stdout, stderr: result.stderr });
    `, {
      eval: true,
      execArgv: ["--input-type=module"],
      workerData: { args: [script, ...args], cwd: process.cwd(), env: { ...process.env, HOME: home, CODEX_HOME: "", CLAUDE_CONFIG_DIR: "", ...env }, input },
    });
    worker.on("message", (message) => resolve(message));
    worker.on("error", reject);
  });
}

test("submit keeps the bearer token off disk and retries only a 503", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-submit-"));
  const summary = join(home, "summary.json");
  writeFileSync(summary, JSON.stringify({ version: "3.0", kind: "observed" }));
  const endpoint = await listen([503, 503, 201, 200]);
  try {
    const args = ["submit", "--origin", `http://127.0.0.1:${endpoint.port}`, "--session", session, "--summary", summary];
    assert.equal(args.includes(token), false);
    const first = await run(args, home);
    assert.equal(first.status, 0, first.stderr);
    const done = `done: the card is ready in the browser tab that opened http://127.0.0.1:${endpoint.port}\n`;
    assert.equal(first.stdout, "http 201\n" + done);
    const retried = await run(args, home);
    assert.equal(retried.status, 0, retried.stderr);
    assert.equal(retried.stdout, "http 200\n" + done);
    assert.equal(endpoint.requests.length, 4);
    assert.deepEqual(endpoint.requests.map((request) => request.key), [endpoint.requests[0].key, endpoint.requests[0].key, endpoint.requests[0].key, endpoint.requests[0].key]);
    assert.equal(endpoint.requests[0].auth, "Bearer " + token);
    assert.equal(endpoint.requests[0].url, "/api/collect/" + session);
    assert.equal(endpoint.requests.every((request) => !request.url.includes(token)), true);
    assert.equal(readFileSync(summary, "utf8").includes(token), false);
    const keyPath = summary + ".idempotency";
    assert.equal(readFileSync(keyPath, "utf8").includes(token), false);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
  } finally {
    endpoint.server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("submit stops on 409 and on a redirect", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-stop-"));
  const summary = join(home, "summary.json");
  writeFileSync(summary, "{\"ok\":true}");
  const conflict = await listen([409]);
  try {
    const denied = await run(["submit", "--origin", `http://127.0.0.1:${conflict.port}`, "--session", session, "--summary", summary], home);
    assert.equal(denied.stdout, "http 409\n");
    assert.equal(conflict.requests.length, 1);
  } finally {
    conflict.server.close();
  }
  const other = join(home, "other.json");
  writeFileSync(other, "{\"ok\":true}");
  const redirect = await listen([302]);
  try {
    const moved = await run(["submit", "--origin", `http://127.0.0.1:${redirect.port}`, "--session", session, "--summary", other], home);
    assert.equal(moved.status, 0, moved.stderr);
    assert.equal(moved.stdout, "http 302\n");
    assert.equal(redirect.requests.length, 1);
  } finally {
    redirect.server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

const scanWindow = ["--from", "2026-09-30T16:00:00Z", "--to", "2026-10-10T16:00:00Z", "--tz", "Asia/Taipei"] as const;
const insideStamp = new Date("2026-10-03T04:00:00Z");

function claudeLog(path: string, marker: string) {
  writeFileSync(path, [
    `{"type":"user","timestamp":"2026-10-03T02:00:00Z","origin":{"kind":"human"},"message":{"role":"user","content":"${marker} one"}}`,
    `{"type":"user","timestamp":"2026-10-03T03:00:00Z","origin":{"kind":"human"},"message":{"role":"user","content":"${marker} two"}}`,
    `{"type":"assistant","timestamp":"2026-10-03T03:05:00Z","message":{"role":"assistant","content":"${marker} agent"}}`,
    "",
  ].join("\n"));
}

function codexLog(path: string, marker: string) {
  writeFileSync(path, [
    '{"timestamp":"2026-10-03T02:00:00Z","type":"session_meta","payload":{"source":"vscode"}}',
    `{"timestamp":"2026-10-03T02:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"text","text":"${marker} one"}]}}`,
    `{"timestamp":"2026-10-03T03:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"text","text":"${marker} two"}]}}`,
    `{"timestamp":"2026-10-03T03:05:00Z","type":"response_item","payload":{"type":"agent_message","content":[{"type":"text","text":"${marker} agent"}]}}`,
    "",
  ].join("\n"));
}

async function drawFixture(count: number) {
  const home = mkdtempSync(join(tmpdir(), "collector-draw-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  for (let i = 0; i < count; i++) {
    const path = join(root, "s" + i + ".jsonl");
    claudeLog(path, "Session " + i);
    utimesSync(path, insideStamp, insideStamp);
  }
  const digest = join(home, "digest.json"), summary = join(home, "summary.json");
  const scan = await run(["scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--out", digest], home, "");
  assert.equal(scan.status, 0, scan.stderr);
  const readDigest = () => JSON.parse(readFileSync(digest, "utf8"));
  const { observedPeriod, coverage, metrics, systemEvidence, candidates } = readDigest();
  const tasks = candidates.map((c: { date: string; client: string }, i: number) => ({
    id: "T" + String(i + 1).padStart(3, "0"), source: c.client, context: "build", date: c.date,
    axes: { EI: "E", SN: "S", TF: i < 7 ? "T" : i < 14 ? "F" : "unclear", JP: "P" },
  }));
  writeFileSync(summary, JSON.stringify({ ...tokenSummary(), observedPeriod, coverage, metrics, systemEvidence, tasks }));
  const readSummary = () => submissionSchema.parse(JSON.parse(readFileSync(summary, "utf8")));
  const paths = ["--summary", summary, "--digest", digest];
  const draw = (...answer: string[]) => run(["draw", ...paths, ...(answer.length ? ["--answer", ...answer] : [])], home, "");
  return { home, root, paths, digest, summary, readDigest, readSummary, draw };
}

test("a 7:7 tie draws beyond 24, skips unclear sessions and only submits the deciding TF pick once", async t => {
  const f = await drawFixture(28);
  t.after(() => rmSync(f.home, { recursive: true, force: true }));
  const endpoint = await listen([201, 200]);
  t.after(() => { endpoint.server.close(); });
  const submit = () => run(["submit", "--origin", "http://127.0.0.1:" + endpoint.port, "--session", session, ...f.paths], f.home);
  const before = toReport(f.readSummary());
  assert.equal(before.assessment.pattern, "ES?P");
  const blocked = await submit();
  assert.match(blocked.stdout, /draw=R25 axes=TF/);
  assert.equal(endpoint.requests.length, 0);
  const pending = f.readDigest().redraw.pending;
  assert.equal(pending.ref, "R25");
  assert.equal((await f.draw()).stdout, blocked.stdout);
  assert.deepEqual(f.readDigest().redraw.pending, pending);
  assert.notEqual((await f.draw("R25", "build", "EI=E", "TF=F")).status, 0);
  assert.notEqual((await f.draw("R25", "build", "TF=I")).status, 0);
  assert.match((await f.draw("R25", "build", "TF=unclear")).stdout, /draw=R26 axes=TF/);
  assert.notEqual((await f.draw("R25", "build", "TF=F")).status, 0);
  assert.match((await f.draw("R26", "build", "TF=F")).stdout, /draw=ready/);
  const after = toReport(f.readSummary());
  assert.equal(after.assessment.pattern, "ESFP");
  assert.equal(after.assessment.axes[2].strength, "lean");
  assert.deepEqual(after.usageLevel, before.usageLevel);
  assert.equal(after.coverage.sampledSessions, 26);
  assert.equal(after.tasks.length, 25);
  assert.deepEqual(after.tasks.at(-1)?.axes, { EI: "unclear", SN: "unclear", TF: "F", JP: "unclear" });
  assert.equal(statSync(f.digest).mode & 0o777, 0o600);
  assert.equal(statSync(f.summary).mode & 0o777, 0o600);
  assert.match((await submit()).stdout, /http 201/);
  assert.match((await submit()).stdout, /http 200/);
  assert.equal(endpoint.requests.length, 2);
  assert.deepEqual(endpoint.requests[0], endpoint.requests[1]);
  assert.doesNotMatch(endpoint.requests[0].body, /Session |turns|redraw|pending|\.jsonl/);
  assert.equal(toReport(submissionSchema.parse(JSON.parse(endpoint.requests[0].body))).assessment.pattern, "ESFP");
});

test("each undecided axis stops separately, with no forced pick when the last session is unclear", async t => {
  const f = await drawFixture(26);
  t.after(() => rmSync(f.home, { recursive: true, force: true }));
  const data = f.readSummary();
  data.tasks.forEach((task, i) => {
    task.axes.EI = i < 12 ? "I" : "E";
    task.axes.SN = i < 2 ? "S" : "unclear";
  });
  writeFileSync(f.summary, JSON.stringify(data));
  assert.match((await f.draw()).stdout, /draw=R25 axes=EI,SN,TF/);
  assert.match((await f.draw("R25", "research", "EI=I", "SN=unclear", "TF=unclear")).stdout, /draw=R26 axes=SN,TF/);
  assert.match((await f.draw("R26", "planning", "SN=N", "TF=unclear")).stdout, /draw=ready/);
  assert.equal(toReport(f.readSummary()).assessment.pattern, "IS?P");
  assert.equal(f.readSummary().tasks.length, 26);
  assert.match((await f.draw()).stdout, /draw=ready/);
});

test("a decided sample needs no new session and a 7:7 tie with no remaining data stays unknown", async t => {
  for (const count of [14, 28]) {
    const f = await drawFixture(count);
    t.after(() => rmSync(f.home, { recursive: true, force: true }));
    const data = f.readSummary();
    if (count === 28) data.tasks[14].axes.TF = "T";
    writeFileSync(f.summary, JSON.stringify(data));
    const before = f.readDigest();
    assert.match((await f.draw()).stdout, /draw=ready/);
    assert.deepEqual(f.readDigest(), before);
    assert.deepEqual(f.readSummary(), data);
    assert.equal(toReport(f.readSummary()).assessment.pattern, count === 14 ? "ES?P" : "ESTP");
  }
});

test("unclear sessions never consume the supplemental task allowance", async t => {
  const f = await drawFixture(38);
  t.after(() => rmSync(f.home, { recursive: true, force: true }));
  let draw = await f.draw();
  for (let i = 25; i < 38; i++) {
    assert.equal(draw.stdout.trim(), "draw=R" + i + " axes=TF");
    draw = await f.draw("R" + i, "other", "TF=unclear");
  }
  assert.equal(draw.stdout.trim(), "draw=R38 axes=TF");
  assert.match((await f.draw("R38", "research", "TF=T")).stdout, /draw=ready/);
  const result = f.readSummary();
  assert.equal(result.coverage.sampledSessions, 38);
  assert.equal(result.tasks.length, 25);
  assert.equal(result.tasks.at(-1)?.id, "T025");
  assert.equal(toReport(result).assessment.pattern, "ESTP");
});

test("redraw resumes the granted window, skips repeated openings and keeps private data out of the summary", async t => {
  const f = await drawFixture(26);
  t.after(() => rmSync(f.home, { recursive: true, force: true }));
  const before = f.readDigest();
  const data = f.readSummary();
  writeFileSync(f.summary, JSON.stringify({ ...data, consent: { ...data.consent, localAnalysisApproved: false } }));
  assert.match((await f.draw()).stderr, /local_analysis_not_approved/);
  writeFileSync(f.summary, JSON.stringify(data));
  const paused = await run(["draw", ...f.paths], f.home, "", { COLLECTOR_FAKE_ELAPSED: "100" });
  assert.match(paused.stdout, /draw=continue/);
  assert.deepEqual(f.readDigest(), before);
  const rank = (name: string) => createHash("sha256").update("agent-mbti-sample-v1\0.claude/projects/demo/" + name).digest("hex");
  const [duplicate, last] = readdirSync(f.root).sort((a, b) => rank(a).localeCompare(rank(b))).slice(24);
  const first = before.candidates[0].turns[0].text;
  claudeLog(join(f.root, duplicate), first.slice(0, -4));
  const path = join(f.root, last);
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("2026-10-03", "2026-10-08"));
  for (const name of [duplicate, last]) utimesSync(join(f.root, name), insideStamp, insideStamp);
  const unknown = join(f.home, ".codex/sessions");
  mkdirSync(unknown, { recursive: true });
  codexLog(join(unknown, "other.jsonl"), "Out of scope");
  utimesSync(join(unknown, "other.jsonl"), insideStamp, insideStamp);
  assert.match((await f.draw()).stdout, /draw=R25 axes=TF/);
  assert.equal(f.readDigest().redraw.pending.date, "2026-10-08");
  assert.doesNotMatch(readFileSync(f.digest, "utf8"), /Out of scope|\.jsonl|\.claude\//);
  assert.match((await f.draw("R25", "build", "TF=T")).stdout, /draw=ready/);
  const result = f.readSummary();
  assert.equal(toReport(result).assessment.pattern, "ESTP");
  assert.equal(result.observedPeriod.to, "2026-10-08");
  assert.equal(result.coverage.sampledSessions, 26);
  assert.deepEqual(result.coverage.sources, ["claude-code"]);
  assert.deepEqual(result.systemEvidence, data.systemEvidence);
  assert.doesNotMatch(readFileSync(f.summary, "utf8"), /\.jsonl|redraw|Out of scope|Session /);
});

test("a spent budget stops before the remaining files are read", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-budget-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  for (const name of ["a", "b", "c"]) {
    const path = join(root, `${name}.jsonl`);
    claudeLog(path, `Budget ${name}`);
    utimesSync(path, insideStamp, insideStamp);
  }
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--budget-seconds", "20", "--out", out,
  ], home, "", { COLLECTOR_FAKE_ELAPSED: "0,100", COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /candidates=1\nfiles_read=1\ncandidates_by_client claude-code=1\n/);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(digest.coverage.scope, "partial");
  assert.equal(digest.coverage.sampledSessions, 1);
  assert.equal(digest.metrics.humanSessions, null);
  assert.equal(digest.metrics.userMessages, null);
  assert.equal(digest.candidates[0].turns[0].text, "Budget b one");
  const raw = readFileSync(out, "utf8");
  assert.equal(raw.includes("Budget a"), false);
  assert.equal(raw.includes("Budget c"), false);
  rmSync(home, { recursive: true, force: true });
});

test("a log larger than 2 MB keeps the tail agent message and drops the middle", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-cap-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  const tail = readFileSync(join(fixture, "sampling/tail.jsonl"));
  const pad = Buffer.from("x".repeat(1024) + "\n");
  const middle = Buffer.from('{"type":"user","timestamp":"2026-10-03T02:00:00Z","origin":{"kind":"human"},"message":{"role":"user","content":"UNIQUE_MIDDLE_MARKER"}}\n');
  const chunks: Buffer[] = [];
  let size = 0;
  while (size < 1_200_000) {
    chunks.push(pad);
    size += pad.length;
  }
  chunks.push(middle);
  size += middle.length;
  while (size < 2_500_000) {
    chunks.push(pad);
    size += pad.length;
  }
  chunks.push(tail);
  const big = join(root, "big.jsonl");
  writeFileSync(big, Buffer.concat(chunks));
  assert.equal(statSync(big).size > 2 * 1024 * 1024, true);
  utimesSync(big, insideStamp, insideStamp);
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /candidates=1\nfiles_read=1\ncandidates_by_client claude-code=1\n/);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(digest.coverage.sampledSessions, 1);
  assert.equal(digest.metrics.humanSessions, null);
  assert.deepEqual(digest.candidates[0].turns, [
    { n: 1, role: "user", kind: "message", text: "Tail user one" },
    { n: 2, role: "user", kind: "message", text: "Tail user two" },
    { n: 3, role: "agent", kind: "message", text: "Tail agent beyond the first megabyte" },
  ]);
  const raw = readFileSync(out, "utf8");
  assert.equal(raw.includes("UNIQUE_MIDDLE_MARKER"), false);
  assert.equal(raw.includes("Tail agent beyond the first megabyte"), true);
  rmSync(home, { recursive: true, force: true });
});

test("sampling reads the listed files in a fixed hashed order", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-spread-"));
  const claudeRoot = join(home, ".claude/projects/demo");
  const codexRoot = join(home, ".codex/sessions/2026/10");
  mkdirSync(claudeRoot, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });
  const rows = [
    [join(claudeRoot, "w40.jsonl"), "claude", "Week forty claude", "2026-09-30T16:00:00Z"],
    [join(claudeRoot, "w41.jsonl"), "claude", "Week forty one claude", "2026-10-05T04:00:00Z"],
    [join(codexRoot, "w40.jsonl"), "codex", "Week forty codex", "2026-09-30T16:00:00Z"],
    [join(codexRoot, "w41.jsonl"), "codex", "Week forty one codex", "2026-10-05T04:00:00Z"],
  ] as const;
  for (const [path, kind, marker, stamp] of rows) {
    if (kind === "claude") claudeLog(path, marker);
    else codexLog(path, marker);
    const when = new Date(stamp);
    utimesSync(path, when, when);
  }
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "claude-code,codex", "--tokscale", "off", "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.candidates.map((candidate: { client: string; turns: { text: string }[] }) => [candidate.client, candidate.turns[0].text]), [
    ["codex", "Week forty codex one"],
    ["claude-code", "Week forty claude one"],
    ["claude-code", "Week forty one claude one"],
    ["codex", "Week forty one codex one"],
  ]);
  assert.equal(digest.coverage.sampledSessions, 4);
  assert.equal(digest.metrics.humanSessions, null);
  assert.equal(digest.metrics.automatedSessions, null);
  assert.equal(digest.metrics.subagentSessions, null);
  assert.equal(digest.metrics.userMessages, null);
  rmSync(home, { recursive: true, force: true });
});

test("a repeat scan reads the same sessions, and new logs only take the slots they outrank", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-stable-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  const add = (from: number, to: number) => {
    for (let i = from; i < to; i++) {
      const path = join(root, `s${i}.jsonl`);
      claudeLog(path, `Stable ${i}`);
      utimesSync(path, insideStamp, insideStamp);
    }
  };
  const picks = async () => {
    const out = join(home, "digest.json");
    const result = await run(["scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--out", out], home, "");
    assert.equal(result.status, 0, result.stderr);
    return (JSON.parse(readFileSync(out, "utf8")).candidates as { turns: { text: string }[] }[]).map((candidate) => candidate.turns[0].text);
  };
  add(0, 30);
  const first = await picks();
  assert.equal(first.length, 24);
  assert.deepEqual(await picks(), first);
  add(30, 35);
  const later = await picks();
  assert.equal(later.length, 24);
  assert.ok(first.filter((text) => later.includes(text)).length >= 19);
  rmSync(home, { recursive: true, force: true });
});

test("every Codex and Claude profile under home is scanned once", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-profiles-"));
  const named = mkdtempSync(join(tmpdir(), "collector-named-"));
  const logs: [string, "claude" | "codex", string][] = [
    [join(home, ".codex/sessions/2026/10/a.jsonl"), "codex", "Default codex"],
    [join(home, ".codex-work/sessions/2026/10/a.jsonl"), "codex", "Work codex"],
    [join(home, ".claude-alt/projects/demo/a.jsonl"), "claude", "Alt claude"],
    [join(named, "sessions/2026/10/a.jsonl"), "codex", "Named codex"],
  ];
  for (const [path, kind, marker] of logs) {
    mkdirSync(join(path, ".."), { recursive: true });
    if (kind === "claude") claudeLog(path, marker);
    else codexLog(path, marker);
    utimesSync(path, insideStamp, insideStamp);
  }
  symlinkSync(join(home, ".codex"), join(home, ".codex-same"));
  const out = join(home, "digest.json");
  const result = await run(["scan", ...scanWindow, "--sources", "claude-code,codex", "--tokscale", "off", "--out", out], home, "", { CODEX_HOME: named });
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.candidates.map((candidate: { turns: { text: string }[] }) => candidate.turns[0].text).sort(), ["Alt claude one", "Default codex one", "Named codex one", "Work codex one"]);
  rmSync(home, { recursive: true, force: true });
  rmSync(named, { recursive: true, force: true });
});

test("each database session ranks on its own, so one database cannot fill every slot", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-db-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  mkdirSync(join(home, ".hermes"));
  for (let i = 0; i < 30; i++) {
    const path = join(root, `c${i}.jsonl`);
    claudeLog(path, `Claude ${i}`);
    utimesSync(path, insideStamp, insideStamp);
  }
  const stamp = insideStamp.getTime() / 1000 - 7200;
  const rows = Array.from({ length: 40 }, (_, i) => [`h${i}`, stamp + i]);
  execFileSync("python3", ["-B", "-c", `
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE sessions (id TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, last_activity_at REAL, model TEXT, input_tokens INT, output_tokens INT, source TEXT, created_source TEXT)")
db.execute("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_name TEXT, timestamp REAL)")
for sid, at in json.loads(sys.argv[2]):
    db.execute("INSERT INTO sessions VALUES (?, NULL, ?, NULL, ?, NULL, NULL, NULL, 'cli', 'user')", (sid, at, at + 60))
    for n, (role, text) in enumerate([("user", sid + " one"), ("user", sid + " two"), ("assistant", sid + " agent")]):
        db.execute("INSERT INTO messages (session_id, role, content, tool_name, timestamp) VALUES (?, ?, ?, NULL, ?)", (sid, role, text, at + n))
db.commit()
`, join(home, ".hermes/state.db"), JSON.stringify(rows)]);
  utimesSync(join(home, ".hermes/state.db"), insideStamp, insideStamp);
  const out = join(home, "digest.json");
  // Seed 3 ranks the database file first when it is one item, which used to fill all 24 slots with its oldest sessions.
  const result = await run(["scan", ...scanWindow, "--sources", "claude-code,other", "--tokscale", "off", "--out", out], home, "", { COLLECTOR_SAMPLE_SEED: "3" });
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  const clients = digest.candidates.map((candidate: { client: string }) => candidate.client);
  assert.equal(clients.length, 24);
  assert.ok(clients.filter((client: string) => client === "claude-code").length >= 6, clients.join(","));
  assert.ok(clients.filter((client: string) => client === "other").length >= 6, clients.join(","));
  rmSync(home, { recursive: true, force: true });
});

test("the session that pasted the Agent MBTI prompt is not a candidate in any locale", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-self-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  const logs: [string, string][] = [...Object.entries(copy).map(([locale, text]) => [`prompt-${locale}`, text.intro] as [string, string]), ["work", "Real work"]];
  for (const [name, marker] of logs) {
    const path = join(root, `${name}.jsonl`);
    claudeLog(path, marker);
    utimesSync(path, insideStamp, insideStamp);
  }
  const out = join(home, "digest.json");
  const result = await run(["scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--out", out], home, "");
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.candidates.map((candidate: { turns: { text: string }[] }) => candidate.turns[0].text), ["Real work one"]);
  rmSync(home, { recursive: true, force: true });
});

test("without Tokscale, the client with the most session files stands in as most used, and submit keeps it", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-busiest-"));
  const claudeRoot = join(home, ".claude/projects/demo");
  const codexRoot = join(home, ".codex/sessions/2026/10");
  mkdirSync(claudeRoot, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });
  for (const [path, write] of [[join(claudeRoot, "a.jsonl"), claudeLog], [join(codexRoot, "a.jsonl"), codexLog], [join(codexRoot, "b.jsonl"), codexLog]] as const) {
    write(path, `Busy ${path.length}`);
    utimesSync(path, insideStamp, insideStamp);
  }
  const out = join(home, "digest.json");
  const result = await run(["scan", ...scanWindow, "--sources", "claude-code,codex", "--tokscale", "off", "--out", out], home, "");
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(digest.metrics.mostUsedClient, "codex");
  assert.equal(digest.metrics.mostUsedModelFamily, "unknown");
  const kept = execFileSync("python3", ["-B", "-c", `
import json, sys
sys.path.insert(0, "public/collector")
import collect
summary = json.loads(sys.argv[1])
collect.apply_tokens(summary, collect.tokscale_empty(0))
print(summary["metrics"]["mostUsedClient"])
`, JSON.stringify({ metrics: digest.metrics, coverage: digest.coverage })], { encoding: "utf8" }).trim();
  assert.equal(kept, "codex");
  rmSync(home, { recursive: true, force: true });
});

test("sampling drops injected parts, automated sessions, duplicate openings, and tool-only sessions", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-sample-rules-"));
  const claudeRoot = join(home, ".claude/projects/demo");
  const codexRoot = join(home, ".codex/sessions/2026/10/03");
  mkdirSync(claudeRoot, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });
  const sampling = join(fixture, "sampling");
  for (const name of [
    "automation.jsonl",
    "contract-review.jsonl",
    "dup-alpha.jsonl",
    "dup-beta.jsonl",
    "injected.jsonl",
    "kbctl.jsonl",
    "tool-run.jsonl",
    "tools-only.jsonl",
    "turning-points.jsonl",
  ]) {
    const path = join(claudeRoot, name);
    cpSync(join(sampling, name), path);
    utimesSync(path, insideStamp, insideStamp);
  }
  const codexPath = join(codexRoot, "tools.jsonl");
  cpSync(join(sampling, "codex-tools.jsonl"), codexPath);
  utimesSync(codexPath, insideStamp, insideStamp);
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "claude-code,codex", "--tokscale", "off", "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /candidates=6\nfiles_read=10\ncandidates_by_client claude-code=5 codex=1\n/);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  const prefix = "Duplicate opening " + "A".repeat(102);
  assert.deepEqual(digest.candidates.map((candidate: { client: string; turns: { text: string }[] }) => [candidate.client, candidate.turns[0].text]), [
    ["codex", "Codex tools user one"],
    ["claude-code", "Please review the contract"],
    ["claude-code", prefix + " BETA"],
    ["claude-code", "Visible request one"],
    ["claude-code", "U00"],
    ["claude-code", "Tool run user one"],
  ]);
  assert.deepEqual(digest.candidates[2].turns, [
    { n: 1, role: "user", kind: "message", text: prefix + " BETA" },
    { n: 2, role: "user", kind: "message", text: "Beta follow up" },
    { n: 3, role: "agent", kind: "message", text: "Beta agent" },
  ]);
  assert.deepEqual(digest.candidates[3].turns, [
    { n: 1, role: "user", kind: "message", text: "Visible request one" },
    { n: 2, role: "user", kind: "message", text: "Visible request two" },
    { n: 3, role: "agent", kind: "message", text: "Visible agent reply" },
  ]);
  assert.deepEqual(digest.candidates[0].turns, [
    { n: 1, role: "user", kind: "message", text: "Codex tools user one" },
    { n: 2, role: "agent", kind: "message", text: "Codex tools agent one" },
    { n: 3, role: "agent", kind: "tool", text: "shell, apply_patch x2" },
    { n: 4, role: "user", kind: "message", text: "Codex tools user two" },
    { n: 5, role: "agent", kind: "message", text: "Codex tools agent two" },
  ]);
  assert.deepEqual(digest.candidates[5].turns, [
    { n: 1, role: "user", kind: "message", text: "Tool run user one" },
    { n: 2, role: "agent", kind: "message", text: "Tool run agent one" },
    { n: 3, role: "agent", kind: "tool", text: "Shell, Read, Grep, Web (+1) x7" },
    { n: 4, role: "user", kind: "message", text: "Tool run user two" },
    { n: 5, role: "agent", kind: "message", text: "Tool run agent two" },
  ]);
  assert.deepEqual(digest.candidates[4].turns.map((turn: { text: string }) => turn.text), [
    "U00", "A00", "U01", "A01", "A04", "U05", "A05", "A08", "U09", "A09", "A12", "U13", "A13", "A16", "U17", "A17", "A20", "U21", "A21", "A24", "U25", "A25", "A29",
  ]);
  const raw = readFileSync(out, "utf8");
  for (const hidden of [
    "hidden context",
    "hidden reminder",
    "hidden notice",
    "hidden rules",
    "hidden tabs",
    "hidden list",
    "Request interrupted",
    "Automation follow up",
    "Kbctl follow up",
    "Alpha follow up",
    "Tools only user one",
    "U02",
    "U29",
  ]) {
    assert.equal(raw.includes(hidden), false, hidden);
  }
  rmSync(home, { recursive: true, force: true });
});

test("a long thread drops middle groups and keeps the opening and the last agent message", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-long-thread-"));
  const root = join(home, ".claude/projects/demo");
  mkdirSync(root, { recursive: true });
  const path = join(root, "long-thread.jsonl");
  cpSync(join(fixture, "sampling/long-thread.jsonl"), path);
  utimesSync(path, insideStamp, insideStamp);
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "claude-code", "--tokscale", "off", "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.candidates[0].turns.map((turn: { text: string }) => turn.text), [
    "U0", "A1", "A2", "U3", "A6", "Shell", "A10", "U16", "A19", "Shell", "A22", "U29", "A30", "A43", "U47", "A49", "A63", "U74", "A88", "Shell", "A91", "U96", "A106", "Shell", "LAST",
  ]);
  rmSync(home, { recursive: true, force: true });
});

test("scan counts automation, subagents, and reused assets without writing paths", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-system-"));
  cpSync("tests/fixtures/collector-system", home, { recursive: true });
  touchTree(home, new Date("2026-10-05T04:00:00Z"), new Set());
  const id = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  setFileTimes(join(home, ".cursor/projects/demo/agent-transcripts", id, `${id}.jsonl`), "2026-10-03T02:00:00Z", "2026-10-03T04:00:00Z");
  const out = join(home, "digest.json");
  const result = await run([
    "scan", "--from", "2026-08-31T16:00:00Z", "--to", "2026-10-10T16:00:00Z", "--tz", "Asia/Taipei",
    "--sources", "codex,claude-code,cursor", "--tokscale", "off", "--out", out,
  ], home, "", { COLLECTOR_SAMPLE_SEED: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /system_files=8\/8\n/);
  const digest = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(digest.systemEvidence, {
    automationSessions: 3,
    subagentSessions: 2,
    automationSpanDays: 21,
    assetWriteSessions: 4,
    assetReuseSessions: 6,
    assetMaintainedAfterAutomation: 3,
    gearKinds: 2,
    filesScanned: 8,
    filesListed: 8,
  });
  const raw = readFileSync(out, "utf8");
  for (const hidden of ["/Users/ada", "sync.sh", "SKILL.md", "solo.mdc", "pre-push", "nightly-sync"]) {
    assert.equal(raw.includes(hidden), false, hidden);
  }
  rmSync(home, { recursive: true, force: true });
});

test("scan leaves system evidence unknown when no log was listed", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-system-empty-"));
  const out = join(home, "digest.json");
  const result = await run([
    "scan", ...scanWindow, "--sources", "codex,claude-code,cursor", "--tokscale", "off", "--out", out,
  ], home, "");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).systemEvidence, {
    automationSessions: null,
    subagentSessions: null,
    automationSpanDays: null,
    assetWriteSessions: null,
    assetReuseSessions: null,
    assetMaintainedAfterAutomation: null,
    gearKinds: null,
    filesScanned: 0,
    filesListed: 0,
  });
  rmSync(home, { recursive: true, force: true });
});

function tokenSummary() {
  return {
    version: "3.0",
    kind: "observed",
    nickname: "Ada",
    consent: { localAnalysisApproved: true, aggregateUploadApproved: true },
    observedPeriod: { from: "2026-10-03", to: "2026-10-04" },
    coverage: {
      scope: "partial",
      sources: ["codex"],
      gaps: ["web_history_unavailable", "no_artifact_inspection", "no_tokscale"],
      sampledSessions: 1,
    },
    metrics: {
      humanSessions: 4,
      automatedSessions: null,
      subagentSessions: null,
      userMessages: null,
      inputTokens: 999,
      outputTokens: 1,
      tokenSource: "authorized_records",
      modelUsage: [{ family: "google", count: 9 }],
      modelUsageUnit: "sessions",
      mostUsedModelFamily: "google",
      mostUsedClient: "chatgpt",
    },
    tasks: [],
  };
}

function pidAlive(pid: number) {
  try {
    const stat = execFileSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" }).trim();
    return stat !== "" && !stat.startsWith("Z");
  } catch {
    return false;
  }
}

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return;
    }
  }
}

test("submit merges tokscale totals and ignores token numbers in the summary", async () => {
  const home = scanHome();
  const bin = join(home, "bin");
  mkdirSync(bin);
  const binary = join(bin, "tokscale");
  writeFileSync(binary, `#!/bin/sh
printf '%s\\n' "$@" > "$HOME/tokscale-args"
cat <<'EOF'
{"entries":[{"client":"codex","model":"gpt-5.4","input":100,"output":40,"cacheRead":7,"messageCount":3},{"client":"claude","model":"claude-opus-4.7","input":100,"output":10,"cacheRead":1,"messageCount":2},{"client":"cursor","model":"gpt-5.4","input":50,"output":50,"cacheRead":0,"messageCount":4}]}
EOF
`);
  chmodSync(binary, 0o755);
  const out = join(home, "digest.json");
  const args = ["scan", ...scanWindow, "--sources", "codex,claude-code,antigravity,cursor,other", "--tokscale", "existing", "--out", out];
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  const endpoint = await listen([201, 201]);
  try {
    const scanned = await run(args, home, "", env);
    assert.equal(scanned.status, 0, scanned.stderr);
    assert.match(scanned.stdout, /tokscale=started\n/);
    const digest = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(digest.metrics.inputTokens, null);
    assert.equal(digest.metrics.outputTokens, null);
    assert.equal(digest.metrics.tokenSource, "unavailable");
    assert.deepEqual(digest.metrics.modelUsage, []);
    assert.equal(digest.metrics.modelUsageUnit, "unknown");
    assert.equal(digest.coverage.gaps.includes("no_tokscale"), true);
    assert.equal(statSync(out + ".tokscale.pending").mode & 0o777, 0o600);
    assert.equal(statSync(out + ".tokscale.json").mode & 0o777, 0o600);
    const summary = join(home, "summary.json");
    writeFileSync(summary, JSON.stringify(tokenSummary()));
    const submitted = await run([
      "submit", "--origin", `http://127.0.0.1:${endpoint.port}`, "--session", session,
      "--summary", summary, "--digest", out,
    ], home, token + "\n", env);
    assert.equal(submitted.status, 0, submitted.stderr);
    assert.match(submitted.stdout, /tokens_filled=true\nhttp 201\n/);
    const body = JSON.parse(endpoint.requests[0].body);
    assert.equal(submissionSchema.safeParse(body).success, true);
    assert.equal(body.metrics.humanSessions, 4);
    assert.equal(body.metrics.inputTokens, 250);
    assert.equal(body.metrics.outputTokens, 100);
    assert.equal(body.metrics.tokenSource, "tokscale");
    assert.deepEqual(body.metrics.modelUsage, [{ family: "openai", count: 240 }, { family: "anthropic", count: 110 }]);
    assert.equal(body.metrics.modelUsageUnit, "reported_tokens");
    assert.equal(body.metrics.mostUsedModelFamily, "openai");
    assert.equal(body.metrics.mostUsedClient, "codex");
    assert.deepEqual(body.coverage.sources, ["codex", "claude-code", "cursor"]);
    assert.deepEqual(body.coverage.gaps, ["web_history_unavailable", "no_artifact_inspection"]);
    const kept = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(kept.metrics.inputTokens, null);
    assert.equal(kept.metrics.tokenSource, "unavailable");
    const recorded = readFileSync(join(home, "tokscale-args"), "utf8");
    assert.match(recorded, /--group-by\nclient,model\n/);
    assert.equal(recorded.includes("client,session,model"), false);
    assert.match(recorded, /--since\n2026-10-01\n/);
    assert.match(recorded, /--until\n2026-10-10\n/);
    writeFileSync(binary, `#!/bin/sh
cat <<'EOF'
{"entries":[{"client":"codex","model":"gpt-5.4","input":80,"output":20,"cacheRead":0,"messageCount":1},{"client":"claude","model":"claude-opus-4.7","input":80,"output":20,"cacheRead":0,"messageCount":1}]}
EOF
`);
    chmodSync(binary, 0o755);
    const tiedScan = await run(args, home, "", env);
    assert.equal(tiedScan.status, 0, tiedScan.stderr);
    writeFileSync(summary + ".tie", JSON.stringify(tokenSummary()));
    const tied = await run([
      "submit", "--origin", `http://127.0.0.1:${endpoint.port}`, "--session", session,
      "--summary", summary + ".tie", "--digest", out,
    ], home, token + "\n", env);
    assert.equal(tied.status, 0, tied.stderr);
    const tie = JSON.parse(endpoint.requests[1].body);
    assert.equal(submissionSchema.safeParse(tie).success, true);
    assert.deepEqual(tie.metrics.modelUsage, [{ family: "anthropic", count: 100 }, { family: "openai", count: 100 }]);
    assert.equal(tie.metrics.modelUsageUnit, "reported_tokens");
    assert.equal(tie.metrics.mostUsedModelFamily, "unknown");
    assert.equal(tie.metrics.mostUsedClient, "unknown");
    assert.equal(tie.metrics.inputTokens, 160);
    assert.equal(tie.metrics.outputTokens, 40);
    assert.equal(tie.metrics.humanSessions, 4);
  } finally {
    endpoint.server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("submit kills a tokscale process that is still running at the deadline", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-tokscale-slow-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const binary = join(bin, "tokscale");
  writeFileSync(binary, `#!/bin/sh
echo $$ > "$HOME/tokscale.pid"
sleep 30
printf '%s\\n' '{"entries":[{"client":"codex","model":"gpt-5.4","input":5,"output":6}]}'
`);
  chmodSync(binary, 0o755);
  const out = join(home, "digest.json");
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  const endpoint = await listen([201]);
  let pid = 0;
  try {
    const scanned = await run([
      "scan", ...scanWindow, "--sources", "codex", "--tokscale", "existing", "--out", out,
    ], home, "", env);
    assert.equal(scanned.status, 0, scanned.stderr);
    pid = JSON.parse(readFileSync(out + ".tokscale.pending", "utf8")).pid;
    assert.equal(pidAlive(pid), true);
    const summary = join(home, "summary.json");
    writeFileSync(summary, JSON.stringify(tokenSummary()));
    const started = Date.now();
    const submitted = await run([
      "submit", "--origin", `http://127.0.0.1:${endpoint.port}`, "--session", session,
      "--summary", summary, "--digest", out, "--wait-seconds", "1",
    ], home);
    const wall = Date.now() - started;
    assert.equal(submitted.status, 0, submitted.stderr);
    assert.ok(wall < 4000, String(wall));
    const waited = Number(submitted.stdout.match(/tokscale_wait_seconds=(\d+\.\d+)/)?.[1]);
    assert.ok(waited >= 0.9 && waited < 3, submitted.stdout);
    assert.match(submitted.stdout, /tokens_filled=false\nhttp 201\n/);
    assert.equal(pidAlive(pid), false);
    const body = JSON.parse(endpoint.requests[0].body);
    assert.equal(submissionSchema.safeParse(body).success, true);
    assert.equal(body.metrics.inputTokens, null);
    assert.equal(body.metrics.outputTokens, null);
    assert.equal(body.metrics.tokenSource, "unavailable");
    assert.deepEqual(body.metrics.modelUsage, []);
    assert.equal(body.metrics.modelUsageUnit, "unknown");
    assert.equal(body.metrics.mostUsedModelFamily, "unknown");
    assert.equal(body.metrics.mostUsedClient, "unknown");
    assert.equal(body.metrics.humanSessions, 4);
    assert.equal(body.coverage.gaps.includes("no_tokscale"), true);
    assert.equal(JSON.stringify(body).includes("999"), false);
  } finally {
    if (pid) killGroup(pid);
    endpoint.server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("scan returns before a slow tokscale process finishes", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-tokscale-early-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const binary = join(bin, "tokscale");
  writeFileSync(binary, `#!/bin/sh
echo $$ > "$HOME/tokscale.pid"
sleep 8
printf '%s\\n' '{"entries":[{"client":"codex","model":"gpt-5.4","input":5,"output":6}]}'
`);
  chmodSync(binary, 0o755);
  const out = join(home, "digest.json");
  const env = { PATH: `${bin}:${process.env.PATH ?? ""}` };
  let pid = 0;
  try {
    const started = Date.now();
    const scanned = await run([
      "scan", ...scanWindow, "--sources", "codex", "--tokscale", "existing", "--out", out,
    ], home, "", env);
    const wall = Date.now() - started;
    assert.equal(scanned.status, 0, scanned.stderr);
    const seconds = Number(scanned.stdout.match(/seconds=(\d+\.\d+)/)?.[1]);
    assert.ok(seconds < 1.5, scanned.stdout);
    assert.ok(wall < 4000, String(wall));
    assert.match(scanned.stdout, /tokscale=started\n/);
    const digest = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(digest.metrics.inputTokens, null);
    assert.equal(digest.metrics.outputTokens, null);
    assert.equal(digest.metrics.tokenSource, "unavailable");
    assert.deepEqual(digest.metrics.modelUsage, []);
    pid = JSON.parse(readFileSync(out + ".tokscale.pending", "utf8")).pid;
    assert.equal(pidAlive(pid), true);
    assert.equal(statSync(out + ".tokscale.json").mode & 0o777, 0o600);
  } finally {
    if (pid) killGroup(pid);
    rmSync(home, { recursive: true, force: true });
  }
});

test("status posts the observed phase and does not store the token", async () => {
  const home = mkdtempSync(join(tmpdir(), "collector-status-"));
  const endpoint = await listen([201]);
  try {
    const result = await run([
      "status", "--origin", `http://127.0.0.1:${endpoint.port}`, "--session", session, "--sequence", "2", "--phase", "validating",
    ], home);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "http 201\n");
    assert.equal(endpoint.requests[0].body, '{"sequence":2,"phase":"validating","approvalKind":null}');
    assert.equal(endpoint.requests[0].url, "/api/collect/" + session + "/status");
    assert.equal(endpoint.requests[0].key, undefined);
  } finally {
    endpoint.server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
