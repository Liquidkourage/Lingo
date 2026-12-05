const assert = require("assert");
const { mergeSolverNames, wordsForRecap } = require("./show-recap");
const { ballDelta } = require("./player-accounts");

assert.deepStrictEqual(mergeSolverNames(["Ada", "ada"], ["Bea"]), ["Ada", "Bea"]);
assert.deepStrictEqual(wordsForRecap(["CRANE", "PLANE"], "STONE", 3), ["CRANE", "PLANE", "STONE"]);
assert.deepStrictEqual(wordsForRecap(["CRANE"], "PLANE", 2), ["CRANE", "PLANE"]);
assert.deepStrictEqual(wordsForRecap(["CRANE"], "CRANE", 1), ["CRANE"]);
assert.strictEqual(ballDelta(10, 12), 2);
assert.strictEqual(ballDelta(12, 10), -2);
assert.strictEqual(ballDelta(4, 4), 0);
assert.strictEqual(ballDelta("7", 0), -7);

console.log("ok");
