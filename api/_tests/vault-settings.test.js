const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { resolveVaultSettings, vaultUrl, withVaultSettings } = require("../_shared/vaultSettings");

// Invented entries; the reference text is built so no setting line looks like a stored value.
const VAULT = "https://example-vault.vault.azure.net/secrets";
const ref = (p) => `${"@Microsoft"}.KeyVault(SecretUri=${VAULT}/${p})`;

// Invented tenant ID.
const TENANT = "00000000-1111-2222-3333-444444444444";
const challenge = (authority) => ({ ok: false, status: 401,
  headers: { get: (h) => h.toLowerCase() === "www-authenticate" ? `Bearer authorization="${authority}", resource="https://vault.azure.net"` : null } });

test("Key Vault references are replaced by the vault value; plain settings stay", async () => {
  const env = { ENTRA_APP_CLIENT_ID: "c", ENTRA_APP_CLIENT_SECRET: "s", LANGDOCK_API_KEY: ref("langdock-api-key/"), SITE: "x" };
  const fetchImpl = async (url, opts) => {
    if (!opts) return challenge(`https://login.microsoftonline.com/${TENANT}`);
    if (url.includes(`login.microsoftonline.com/${TENANT}/`)) return { ok: true, json: async () => ({ access_token: "tok" }) };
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

test("the tenant comes only from login.microsoftonline.com; otherwise no secret is sent", async () => {
  for (const authority of ["https://evil.example.com/" + TENANT, "https://login.microsoftonline.com/common"]) {
    const fetchImpl = async (url, opts) => { if (opts) throw new Error("must not sign in"); return challenge(authority); };
    await assert.rejects(resolveVaultSettings({ ENTRA_APP_CLIENT_SECRET: "s", X: ref("x/") }, fetchImpl), /did not name its tenant/);
  }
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
