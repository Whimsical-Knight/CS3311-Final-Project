process.env.DATABASE_URL ||= "postgres://test:test@localhost:5432/test";
process.env.SESSION_SECRET ||= "unit-test-session-secret-with-more-than-32-characters";
process.env.NODE_ENV ||= "test";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  validateCoordinates,
  validateCredentials,
  validateEmail,
  validateName,
  validatePassword
} = require("../server");

test("validates and normalizes registration credentials", () => {
  assert.deepEqual(
    validateCredentials({
      email: " Explorer@Example.com ",
      password: "a-very-long-password",
      displayName: "  Data Explorer "
    }, true),
    {
      email: "explorer@example.com",
      password: "a-very-long-password",
      displayName: "Data Explorer"
    }
  );
});

test("rejects short passwords and invalid email addresses", () => {
  assert.throws(() => validateCredentials({
    email: "user@example.com",
    password: "short",
    displayName: "Explorer"
  }, true), { status: 400 });
  assert.throws(() => validateCredentials({
    email: "not-an-email",
    password: "a-very-long-password"
  }, false), { status: 400 });
});

test("normalizes emails and enforces password byte limits", () => {
  assert.equal(validateEmail(" Explorer@Example.com "), "explorer@example.com");
  assert.throws(() => validateEmail("invalid"), { status: 400 });
  assert.equal(validatePassword("long-enough-password"), "long-enough-password");
  assert.throws(() => validatePassword("short"), { status: 400 });
  assert.throws(() => validatePassword("é".repeat(37)), { status: 400 });
});

test("validates paired finite numeric observations", () => {
  assert.doesNotThrow(() => validateCoordinates([1, 2], [3, 4]));
  assert.throws(() => validateCoordinates([1], [1, 2]), { status: 400 });
  assert.throws(() => validateCoordinates([1, Infinity], [2, 3]), { status: 400 });
  assert.throws(() => validateCoordinates([], []), { status: 400 });
});

test("validates and trims saved record names", () => {
  assert.equal(validateName("  Sales data ", "Dataset name"), "Sales data");
  assert.throws(() => validateName(" ", "Dataset name"), { status: 400 });
  assert.throws(() => validateName("x".repeat(61), "Dataset name"), { status: 400 });
});
