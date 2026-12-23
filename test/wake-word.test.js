const test = require("node:test");
const assert = require("node:assert/strict");
const { WakeWord, wakeCommand } = require("../app/wake-word");

test("both wake phrases are heard, with or without a command", () => {
  for (const text of [
    "Hey KAIN",
    "Hey, Kane.",
    "hey free fall",
    "Hey FreeFall!",
    "OK Cain",
  ])
    assert.equal(wakeCommand(text), "", text);
  assert.equal(wakeCommand("Hey KAIN, open Chrome."), "open Chrome.");
});

test("ordinary talk never wakes it", () => {
  for (const text of [
    "",
    "Kain is a name",
    "free fall is fun",
    "I said hey Kain yesterday",
    "hey Karen",
  ])
    assert.equal(wakeCommand(text), null, text);
});

test("it stays deaf while something else is under way", async () => {
  const woke = [];
  let idle = false;
  const wake = new WakeWord({
    recognize: async () => "Hey KAIN, open Chrome",
    active: () => idle,
    woke: (command) => woke.push(command),
  });
  await wake.check("clip");
  assert.deepEqual(woke, []);
  idle = true;
  await wake.check("clip");
  assert.deepEqual(woke, ["open Chrome"]);
});
