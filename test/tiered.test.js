const test = require("node:test");
const assert = require("node:assert/strict");
const { needsCloud, Tiered } = require("../app/tiered");
const { pull } = require("../app/local-models");

test("only demanding requests are sent to Gemini up front", () => {
  for (const text of [
    "Fix the bug in this script",
    "Write a Python function that sorts a list",
    "Why is this traceback happening?",
    "Compare these two plans step by step",
    "Ask Gemini what this is",
    "open Word and write a letter to my landlord",
    "opening office suite and working on it",
    "open Chrome, then search for train times",
    "Write an email to Sam saying I'll be late",
    "please fill in this form",
  ])
    assert.equal(needsCloud(text), true, text);
  for (const text of [
    "open VS Code",
    "open the calculator app",
    "scroll down",
    "what is on my screen",
    "click the blue button",
    "open the Rock and Roll app",
    "what does this email say",
  ])
    assert.equal(needsCloud(text), false, text);
});

const callbacks = () => {
  const seen = { done: [], status: [], errors: [] };
  return {
    seen,
    options: {
      model: "qwen3-vl:2b-instruct",
      language: "en",
      preferences: "",
      arm() {},
      cancel() {},
      status: (text) => seen.status.push(text),
      done: (text) => seen.done.push(text),
      error: (text) => seen.errors.push(text),
      frame: async () => "data:image/jpeg;base64,AA",
      act: async () => assert.fail("Nothing should be done."),
    },
  };
};
const ollama = (content) => async (url) => ({
  ok: true,
  json: async () =>
    url.endsWith("/api/show")
      ? { capabilities: ["vision"] }
      : { done: true, done_reason: "stop", message: { content } },
});

test("a local answer never touches the cloud key", async () => {
  const { seen, options } = callbacks();
  const client = new Tiered(
    null,
    { ...options, cloudKey: () => assert.fail("The key was read.") },
    ollama('{"answer":"A folder.","steps":[]}'),
  );
  await client.ask("what is on my screen");
  assert.deepEqual(seen.done, ["A folder."]);
});

for (const [name, text, local] of [
  ["a coding request goes to Gemini", "debug this python code", null],
  ["a reply the local model garbled goes to Gemini", "what is this", "nope"],
])
  test(name + " and says so", async () => {
    const { seen, options } = callbacks();
    const sent = [];
    const request = async (url, init) => {
      if (url.startsWith("http://127.0.0.1")) return ollama(local)(url);
      sent.push(url);
      assert.equal(init.headers.Authorization, "Bearer test-key");
      const data = JSON.stringify({
        choices: [{ delta: { content: "Fixed." }, finish_reason: "stop" }],
      });
      return new Response("data: " + data + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const client = new Tiered(
      null,
      { ...options, cloudKey: () => "test-key" },
      request,
    );
    await client.ask(text);
    assert.deepEqual(seen.errors, []);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /generativelanguage\.googleapis\.com/);
    assert.ok(seen.status.includes("Asking Gemini…"));
    assert.deepEqual(seen.done, ["Fixed.\n\nAnswered by Gemini"]);
  });

test("without a key, a hard request stays on this computer", async () => {
  const { seen, options } = callbacks();
  const client = new Tiered(
    null,
    { ...options, cloudKey: () => "" },
    ollama('{"answer":"Local.","steps":[]}'),
  );
  await client.ask("debug this python code");
  assert.deepEqual(seen.done, ["Local."]);
});

test("a model download reports bytes and needs Ollama to finish", async () => {
  const lines = (list) => async () =>
    new Response(list.map((line) => JSON.stringify(line)).join("\n"));
  const progress = [];
  await pull("m", {
    request: lines([
      { digest: "a", total: 10, completed: 5 },
      { status: "success" },
    ]),
    progress: (done, total) => progress.push([done, total]),
  });
  assert.deepEqual(progress.at(-1), [5, 10]);
  await assert.rejects(pull("m", { request: lines([]) }), /stopped/);
  await assert.rejects(
    pull("m", {
      request: async () => {
        throw Error("refused");
      },
    }),
    { kind: "ollama" },
  );
});
