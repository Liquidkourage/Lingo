const assert = require("assert");
const { openBanner, resultBanner, buildShow, debitBall, normalizeShotStake, personalNote } = require("./shot-calls");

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
assert.strictEqual(debitBall(4), 3);
assert.strictEqual(debitBall(0), -1);
assert.strictEqual(debitBall(-2), -3);
assert.strictEqual(normalizeShotStake(1), 1);
assert.strictEqual(normalizeShotStake(0), 0);
assert.strictEqual(normalizeShotStake(2), 2);
assert.strictEqual(normalizeShotStake(9), 5);
assert.strictEqual(normalizeShotStake("1"), 1);
assert.strictEqual(normalizeShotStake("yes"), 0);
assert.deepStrictEqual(buildShow("open", [
  { callerName: "Jordan", doubts: 1, bettor: "Alex" },
  { callerName: "Sam", doubts: 0 },
]), {
  cards: [
    {
      id: "call:Jordan:bet",
      tone: "call",
      kicker: "Shot call",
      name: "Jordan",
      verdict: "",
      bettor: "Alex",
      balls: 1,
    },
    {
      id: "call:Sam",
      tone: "call",
      kicker: "Shot call",
      name: "Sam",
      verdict: "",
      bettor: "",
      balls: 0,
    },
  ],
});
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", stake: 4 },
]).cards[0].balls, 4);
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", stake: 1, doubts: 0 },
]).cards[0].balls, 1);
assert.strictEqual(buildShow("open", [
  { callerName: "Jordan", stake: 0, doubts: 0 },
]).cards[0].balls, 0);
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1, bettor: "Alex" },
  { callerName: "Jordan", correct: true, paidCount: 3, bettor: "Bea" },
]).cards[1].name, "Jordan");
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1 },
]).cards[0].verdict, "Missed");
assert.strictEqual(buildShow("result", [
  { callerName: "Jordan", correct: true, paidCount: 3 },
]).cards[0].balls, 3);
assert.strictEqual(buildShow("result", [
  { callerName: "Sam", correct: false, paidCount: 1, bettor: "Alex" },
]).cards[0].bettor, "Alex");
assert.strictEqual(resultBanner([
  { callerName: "Jordan", correct: true, paidCount: 3 },
]), "Jordan had it. Won 3 balls.");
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
