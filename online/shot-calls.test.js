const assert = require("assert");
const { openBanner, resultBanner, buildShow, canCoverDoubt, personalNote } = require("./shot-calls");

assert.strictEqual(openBanner(["Jordan"]), "Shot call: Jordan");
assert.strictEqual(openBanner(["Jordan", "Sam"]), "Shot calls: Jordan and Sam");
assert.strictEqual(openBanner(["Jordan", "Sam", "Alex", "Bea"]), "Shot calls: Jordan, Sam +2");
assert.strictEqual(resultBanner([
  { callerName: "Jordan", correct: true, paidCount: 2 },
  { callerName: "Sam", correct: false, paidCount: 1 },
]), "Jordan had it. 2 pay. Sam missed. 1 collect.");
assert.strictEqual(canCoverDoubt(2, 1, 1, 0), true);
assert.strictEqual(canCoverDoubt(1, 1, 3, 0), false);
assert.strictEqual(canCoverDoubt(4, 0, 1, 1), false);
assert.deepStrictEqual(buildShow("open", [
  { callerName: "Jordan", doubts: 2 },
  { callerName: "Sam", doubts: 0 },
]), {
  tone: "call",
  kicker: "Shot call",
  name: "Jordan",
  verdict: "",
  chorus: ["Sam"],
  balls: 2,
});
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1 },
  { callerName: "Jordan", correct: true, paidCount: 3 },
]).name, "Jordan");
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1 },
]).verdict, "Missed");
assert.strictEqual(personalNote(
  { correct: true, paidCount: 2 },
  [{ callerName: "Sam", correct: false, paid: true }],
), "You had it. 2 paid you. You doubted Sam and collected 1.");

console.log("ok");
