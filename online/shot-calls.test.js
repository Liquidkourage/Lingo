const assert = require("assert");
const { openBanner, resultBanner, buildShow, canCoverBet, hasFreeBall, normalizeShotStake, personalNote } = require("./shot-calls");

assert.strictEqual(openBanner(["Jordan"]), "Shot call: Jordan");
assert.strictEqual(openBanner(["Jordan", "Sam"]), "Shot calls: Jordan and Sam");
assert.strictEqual(openBanner(["Jordan", "Sam", "Alex", "Bea"]), "Shot calls: Jordan, Sam +2");
assert.strictEqual(resultBanner([
  { callerName: "Jordan", correct: true, paidCount: 1 },
  { callerName: "Sam", correct: false, paidCount: 1 },
]), "Jordan had it. Won 1 ball. Sam missed. Paid 1 ball.");
assert.strictEqual(resultBanner([
  { callerName: "Jordan", correct: true, paidCount: 0 },
]), "Jordan had it.");
assert.strictEqual(hasFreeBall(1, 0), true);
assert.strictEqual(hasFreeBall(1, 1), false);
assert.strictEqual(hasFreeBall(0, 0), false);
assert.strictEqual(normalizeShotStake(1), 1);
assert.strictEqual(normalizeShotStake(0), 0);
assert.strictEqual(normalizeShotStake(2), 0);
assert.strictEqual(normalizeShotStake("1"), 1);
assert.strictEqual(normalizeShotStake("yes"), 0);
assert.strictEqual(canCoverBet(1, false, 1, 1, 0), true);
assert.strictEqual(canCoverBet(1, true, 1, 3, 0), false);
assert.strictEqual(canCoverBet(0, false, 1, 3, 0), false);
assert.strictEqual(canCoverBet(1, false, 2, 3, 0), false);
assert.strictEqual(canCoverBet(2, false, 1, 0, 0), false);
assert.strictEqual(canCoverBet(2, false, 1, 1, 1), false);
assert.strictEqual(canCoverBet(2, false, 1, 2, 1), true);
assert.deepStrictEqual(buildShow("open", [
  { callerName: "Jordan", doubts: 1 },
  { callerName: "Sam", doubts: 0 },
]), {
  tone: "call",
  kicker: "Shot call",
  name: "Jordan",
  verdict: "",
  chorus: ["Sam"],
  balls: 1,
});
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", doubts: 4 },
]).balls, 1);
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", stake: 1, doubts: 0 },
]).balls, 1);
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", stake: 0, doubts: 0 },
]).balls, 0);
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1 },
  { callerName: "Jordan", correct: true, paidCount: 3 },
]).name, "Jordan");
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1 },
]).verdict, "Missed");
assert.strictEqual(buildShow("result", [
  { callerName: "Jordan", correct: true, paidCount: 3 },
]).balls, 1);
assert.strictEqual(personalNote(
  { correct: true, paidCount: 1 },
  [{ callerName: "Sam", correct: false, paid: true }],
), "You had it. You won 1 ball. You bet against Sam and collected 1 ball.");
assert.strictEqual(personalNote(
  { correct: true, paidCount: 0 },
  [],
), "You had it. Nobody bet.");
assert.strictEqual(personalNote(
  null,
  [{ callerName: "Sam", correct: true, paid: true }],
), "You bet against Sam and paid 1 ball.");

console.log("ok");
