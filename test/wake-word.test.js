const test = require("node:test");
const assert = require("node:assert");
const { isWakeWord, Utterances } = require("../app/wake-word");

test("matches only the wake phrases", () => {
  for (const text of [
    "Hey FreeFall.",
    "Hey Titan!",
    "Hey KAIN Titan",
    "Hey, free-fall!",
    "Hey Kane",
    "hey KAIN",
  ])
    assert.ok(isWakeWord(text), text);
  for (const text of ["", "Kain", "free fall", "hey there", "I said hey Kain"])
    assert.ok(!isWakeWord(text), text);
});

test("hands over one short utterance after a pause", () => {
  let heard = 0;
  const utterances = new Utterances(() => heard++);
  const loud = Buffer.alloc(640);
  for (let i = 0; i < 640; i += 2) loud.writeInt16LE(8000, i);
  const push = (block, times) => {
    for (let i = 0; i < times; i++) utterances.push(block);
  };
  push(loud, 40);
  push(Buffer.alloc(640), 30);
  assert.equal(heard, 1);
  push(loud, 200);
  push(Buffer.alloc(640), 30);
  assert.equal(heard, 1);
});
