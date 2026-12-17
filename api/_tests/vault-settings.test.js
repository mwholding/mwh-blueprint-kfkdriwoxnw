const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveVaultSettings, vaultUrl, withVaultSettings } = require("../_shared/vaultSettings");

// Invented entries; the reference text is built so no setting line looks like a stored value.
const VAULT = "https://example-vault.vault.azure.net/secrets";
const ref = (p) => `${"@Microsoft"}.KeyVault(SecretUri=${VAULT}/${p})`;

test("Key Vault references are replaced by the vault value; plain settings stay", async () => {
  const env = { AAD_CLIENT_ID: "c", AAD_CLIENT_SECRET: "s", KEY_VAULT_TENANT_ID: "t", LANGDOCK_API_KEY: ref("langdock-api-key/"), SITE: "x" };
  const fetchImpl = async (url, opts) => {
    if (url.includes("login.microsoftonline.com/t/")) return { ok: true, json: async () => ({ access_token: "tok" }) };
    assert.equal(opts.headers.authorization, "Bearer tok");
    return { ok: true, json: async () => ({ value: "invented-value" }) };
  };
  assert.deepEqual(await resolveVaultSettings(env, fetchImpl), ["LANGDOCK_API_KEY"]);
  assert.equal(env.LANGDOCK_API_KEY, "invented-value");
  assert.equal(env.SITE, "x");
});

test("no references: nothing is called", async () => {
  assert.deepEqual(await resolveVaultSettings({ SITE: "x" }, async () => { throw new Error("must not call"); }), []);
});

test("references without KEY_VAULT_TENANT_ID fail with a clear message", async () => {
  await assert.rejects(resolveVaultSettings({ X: ref("x/") }, async () => ({})), /KEY_VAULT_TENANT_ID is not set/);
});

test("only vault.azure.net references are accepted", () => {
  assert.equal(vaultUrl(ref("x/").replace(VAULT, "https://evil.example.com/secrets")), null);
  assert.equal(vaultUrl(ref("a-b/")), `${VAULT}/a-b?api-version=7.4`);
});

test("the wrapper keeps the handler's properties and passes its arguments", async () => {
  const handler = async (context, req) => { context.res = { body: req.q }; };
  handler.extra = 1;
  const ctx = {};
  const wrapped = withVaultSettings(handler);
  await wrapped(ctx, { q: "ok" });
  assert.equal(ctx.res.body, "ok");
  assert.equal(wrapped.extra, 1);
});

test("every Function reads Key Vault settings first", () => {
  const api = path.join(__dirname, "..");
  for (const dir of fs.readdirSync(api)) {
    const file = path.join(api, dir, "index.js");
    if (dir.startsWith("_") || !fs.existsSync(file)) continue;
    assert.match(fs.readFileSync(file, "utf8"), /withVaultSettings\(module\.exports\)\s*;?\s*$/, `${dir}/index.js`);
  }
});
