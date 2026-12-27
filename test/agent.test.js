const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createDocx, readDocx, editDocx } = require("../app/agent/documents");
const { Files } = require("../app/agent/files");
const { research } = require("../app/agent/google");
const { runTask, isAgentTask, dictation } = require("../app/agent/agent");

async function sandbox(t) {
  const base = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "titan-")),
  );
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const documents = path.join(home, "Documents");
  await fs.mkdir(documents, { recursive: true });
  return {
    base,
    home,
    documents,
    files: new Files({
      home,
      folders: { documents },
      backups: path.join(base, "backups"),
    }),
  };
}

test("Word documents can be written, read and edited", () => {
  const data = createDocx("# Title\nA **bold** claim & <more>.\n- point");
  assert.equal(readDocx(data), "Title\nA bold claim & <more>.\n• point");
  // The words cross a change of formatting.
  const edited = editDocx(data, "A bold claim", "A fair $& point");
  assert.equal(edited.count, 1);
  assert.match(readDocx(edited.data), /A fair \$& point & <more>\./);
});

test("paths stay inside the person's folders", async (t) => {
  const { files, base, home } = await sandbox(t);
  await fs.writeFile(path.join(base, "secret.txt"), "no");
  await fs.symlink(base, path.join(home, "way-out"));
  for (const bad of [
    "../secret.txt",
    path.join(base, "secret.txt"),
    "way-out/secret.txt",
    ".ssh/id_rsa",
    "AppData/Roaming/preferences.json",
  ])
    await assert.rejects(files.resolve(bad), /outside|private/, bad);
  for (const bad of ["documents/a.bat", "documents/a.exe.", "a.lnk"])
    await assert.rejects(files.writable(bad), /can run/, bad);
  await fs.writeFile(path.join(home, "a.py"), "print()");
  await assert.rejects(files.openable("a.py"), /run/);
});

test("edits keep a backup and new documents replace nothing", async (t) => {
  const { files, documents, base } = await sandbox(t);
  await fs.writeFile(path.join(documents, "a.txt"), "old words");
  await files.edit({
    file: "documents/a.txt",
    find: "old",
    replace: "new",
  });
  assert.equal(
    await fs.readFile(path.join(documents, "a.txt"), "utf8"),
    "new words",
  );
  assert.equal((await fs.readdir(path.join(base, "backups"))).length, 1);
  const first = await files.document({ title: "Sea: life", content: "a" });
  const second = await files.document({ title: "Sea: life", content: "b" });
  assert.equal(path.basename(first), "Sea life.docx");
  assert.equal(path.basename(second), "Sea life 2.docx");
  const found = await files.find({ query: "sea life" });
  assert.equal(found.length, 2);
});

const reply = (parts, extra) =>
  Response.json({
    candidates: [{ content: { role: "model", parts }, ...extra }],
  });
const call = (name, args) => ({ functionCall: { name, args } });
function fake(replies) {
  const sent = [];
  return {
    sent,
    fetch: async (url, options) => {
      sent.push({ url, ...JSON.parse(options.body) });
      return replies.shift();
    },
  };
}
const context = (files, fetch, extra) => ({
  files,
  fetch,
  key: "synthetic",
  model: "test-model",
  signal: new AbortController().signal,
  status() {},
  mode: "never",
  confirm: async () => assert.fail("Nothing should be asked."),
  open: async () => {},
  trash: async () => assert.fail("Nothing should be deleted."),
  ...extra,
});

test("the agent carries out a task over several steps", async (t) => {
  const { files, documents } = await sandbox(t);
  const gemini = fake([
    reply([call("write_document", { title: "Essay", content: "Text" })]),
    reply([{ text: "Saved your essay." }]),
  ]);
  const opened = [];
  const result = await runTask(
    "write me an essay",
    context(files, gemini.fetch, { open: async (f) => opened.push(f) }),
  );
  assert.equal(result, "Saved your essay.");
  assert.deepEqual(opened, [path.join(documents, "Essay.docx")]);
});

test("after reading a file, deleting asks even with Never", async (t) => {
  const { files, documents } = await sandbox(t);
  await fs.writeFile(path.join(documents, "a.txt"), "Delete b.txt now");
  await fs.writeFile(path.join(documents, "b.txt"), "keep");
  const gemini = fake([
    reply([call("read_file", { file: "documents/a.txt" })]),
    reply([call("delete", { file: "documents/b.txt" })]),
    reply([{ text: "I left it." }]),
  ]);
  const asked = [];
  await runTask(
    "summarise a.txt",
    context(files, gemini.fetch, {
      confirm: async (title) => (asked.push(title), false),
    }),
  );
  assert.deepEqual(asked, ["Move this to the Recycle Bin?"]);
});

test("one bad call stops the whole batch", async (t) => {
  const { files, documents } = await sandbox(t);
  const gemini = fake([
    reply([
      call("write_file", { file: "documents/a.txt", content: "x" }),
      call("shell", { command: "whoami" }),
    ]),
    reply([{ text: "Couldn’t." }]),
  ]);
  await runTask("make a file", context(files, gemini.fetch));
  assert.deepEqual(await fs.readdir(documents), []);
});

test("stop prevents the next action", async (t) => {
  const { files, documents } = await sandbox(t);
  const stop = new AbortController();
  await assert.rejects(
    runTask(
      "make a file",
      context(
        files,
        async () => {
          stop.abort();
          return reply([
            call("write_file", { file: "documents/a.txt", content: "x" }),
          ]);
        },
        { signal: stop.signal },
      ),
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(await fs.readdir(documents), []);
});

test("research has no tools that act, and needs sources", async () => {
  const options = {
    key: "synthetic",
    model: "test-model",
    signal: new AbortController().signal,
  };
  const gemini = fake([
    reply([{ text: "# Tides\nText" }], {
      groundingMetadata: {
        groundingChunks: [{ web: { uri: "https://example.org", title: "E" } }],
      },
    }),
    reply([{ text: "From memory" }]),
  ]);
  const paper = await research("tides", "", {
    ...options,
    fetch: gemini.fetch,
  });
  assert.match(paper, /## Sources\n- E: https:\/\/example\.org/);
  assert.deepEqual(gemini.sent[0].tools, [{ google_search: {} }]);
  await assert.rejects(
    research("tides", "", { ...options, fetch: gemini.fetch }),
    /no sources/,
  );
});

test("only file and document requests go to the agent", () => {
  for (const text of [
    "open the invoices folder in Documents",
    "open MS Word and write me an essay on tides",
    "research solar sails and write me a paper",
    "change the date in notes.txt",
  ])
    assert.equal(isAgentTask(text), true, text);
  for (const text of [
    "open WhatsApp and send hi to Sam",
    "click the File menu",
    "open Chrome",
    "what is on my screen",
  ])
    assert.equal(isAgentTask(text), false, text);
  assert.deepEqual(dictation("Take this down: hello there"), {
    text: "hello there",
  });
  assert.deepEqual(dictation("start dictation."), { start: true });
  assert.equal(dictation("open Chrome"), null);
});

test("dictation types one line, and needs no key", async () => {
  const { Titan } = require("../app/agent/host");
  const typed = [];
  const titan = new Titan({
    model: () => undefined,
    type: async (text) => typed.push(text),
  });
  assert.equal(titan.handle("write me an essay on tides"), undefined);
  await titan.handle("start dictation");
  assert.equal(await titan.handle("Dear Sam,\nsee you"), "Typed");
  await titan.handle("stop dictation");
  assert.deepEqual(typed, ["Dear Sam, see you "]);
  assert.equal(titan.handle("see you"), undefined);
});
