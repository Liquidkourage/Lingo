const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const lk = require("./lkAccounts");

test("a linked Lingo account follows the shared password", () => {
  assert.equal(lk.decidePasswordSync({
    hasLocal: true, localOk: false, linked: true, sharedExists: true, sharedOk: true, unavailable: false,
  }), "shared");
  assert.equal(lk.decidePasswordSync({
    hasLocal: true, localOk: true, linked: true, sharedExists: true, sharedOk: false, unavailable: false,
  }), "stale");
  assert.equal(lk.decidePasswordSync({
    hasLocal: true, localOk: true, linked: false, sharedExists: false, sharedOk: false, unavailable: true,
  }), "local");
});

test("Lingo hashes convert to the shared scrypt form", () => {
  const salt = "ab".repeat(16);
  const hash = "cd".repeat(64);
  const lingo = `${salt}:${hash}`;
  assert.equal(lk.toSharedHash(lingo), `scrypt:${lingo}`);
  assert.equal(lk.toLingoHash(`scrypt:${lingo}`), lingo);
  assert.equal(lk.hashesMatch(lingo, `scrypt:${lingo}`), true);
  assert.equal(lk.hashesMatch(lingo, `scrypt:${salt}:${"ee".repeat(64)}`), false);
});

test("an existing Lingo player links only when the password hash matches", () => {
  const remote = {
    id: "uuid-1",
    email: "ada@example.com",
    passwordHash: "scrypt:aa:bb",
    displayName: "Ada",
  };
  assert.equal(lk.planLink({ localByLkId: { id: 7 }, localByEmail: null, remote }).action, "use");
  assert.equal(
    lk.planLink({
      localByLkId: null,
      localByEmail: { id: 7, password_hash: "aa:bb" },
      remote,
    }).action,
    "link",
  );
  assert.equal(
    lk.planLink({
      localByLkId: null,
      localByEmail: { id: 7, password_hash: "cc:dd" },
      remote,
    }).action,
    "refuse",
  );
  assert.equal(lk.planLink({ localByLkId: null, localByEmail: null, remote }).action, "create");
});

test("only a valid shared-account token is accepted", () => {
  const secret = "test-secret";
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({
    sub: "uuid-1",
    typ: "lk-player",
    exp: Math.floor(Date.now() / 1000) + 60,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  assert.equal(lk.identityIdFromToken(`${header}.${body}.${sig}`, secret), "uuid-1");
  assert.equal(lk.identityIdFromToken(`${header}.${body}.${sig}`, "other"), null);
});
