// Optional: app settings that point at an Azure Key Vault. Static Web Apps resolves
// @Microsoft.KeyVault(SecretUri=...) references only for its own sign-in settings, not for the managed functions
// (Microsoft Learn, "Securing authentication secrets in Azure Key Vault"), so the code would see the reference
// text. Every Function's index.js ends with `module.exports = withVaultSettings(module.exports)`; before the first
// request of an instance, each such setting is read from the vault, signed in as the site's Entra app
// (ENTRA_APP_CLIENT_ID and ENTRA_APP_CLIENT_SECRET, which sign-in needs anyway; role Key Vault Secrets User on the vault).
// The vault's tenant is read from the vault's own answer to an unsigned request (the challenge Azure SDKs use), so no
// tenant setting is needed. Without references nothing happens. Limit: a secret replaced in the vault arrives
// at the next cold start or app setting change. SETUP.md, "Keys in Azure Key Vault".
const PREFIX = "@Microsoft.KeyVault(";
const REF = /^@Microsoft\.KeyVault\(SecretUri=(https:\/\/[a-z0-9-]+\.vault\.azure\.net\/secrets\/[A-Za-z0-9-]+)(?:\/([A-Za-z0-9]*))?\/?\)$/;

function vaultUrl(reference) {
  const m = REF.exec(String(reference).trim());
  return m ? `${m[1]}${m[2] ? `/${m[2]}` : ""}?api-version=7.4` : null;
}

const TENANT = /authorization="https:\/\/login\.microsoftonline\.com\/([0-9a-f-]{36})"/i;

// The vault answers an unsigned request with 401 and names its tenant in WWW-Authenticate. Only a tenant ID at
// login.microsoftonline.com is accepted, so the client secret goes nowhere else.
async function vaultTenant(url, fetchImpl) {
  const res = await fetchImpl(url);
  const m = TENANT.exec(res.headers?.get?.("www-authenticate") || "");
  if (!m) throw new Error(`Key Vault did not name its tenant (HTTP ${res.status})`);
  return m[1];
}

async function vaultToken(tenant, env, fetchImpl) {
  const res = await fetchImpl(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.ENTRA_APP_CLIENT_ID || "",
      client_secret: env.ENTRA_APP_CLIENT_SECRET || "",
      scope: "https://vault.azure.net/.default",
    }),
  });
  if (!res.ok) throw new Error(`Key Vault sign-in failed: HTTP ${res.status}`);
  return (await res.json()).access_token;
}

async function resolveVaultSettings(env = process.env, fetchImpl = fetch) {
  const refs = Object.keys(env).filter((k) => typeof env[k] === "string" && env[k].startsWith(PREFIX));
  if (!refs.length) return [];
  const urls = Object.fromEntries(refs.map((name) => {
    const url = vaultUrl(env[name]);
    if (!url) throw new Error(`App setting ${name}: not a valid Key Vault reference`);
    return [name, url];
  }));
  const token = await vaultToken(await vaultTenant(urls[refs[0]], fetchImpl), env, fetchImpl);
  await Promise.all(refs.map(async (name) => {
    const url = urls[name];
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`App setting ${name}: Key Vault answered HTTP ${res.status}`);
    env[name] = (await res.json()).value;
  }));
  return refs;
}

let ready = null;
// Resolves once per instance; a failure is retried on the next request.
function vaultSettingsReady() {
  if (!ready) ready = resolveVaultSettings().catch((err) => { ready = null; throw err; });
  return ready;
}

// Wraps a Function's handler; properties of the handler stay.
function withVaultSettings(handler) {
  const wrapped = async function (context, ...args) {
    await vaultSettingsReady();
    return handler.call(this, context, ...args);
  };
  return Object.assign(wrapped, handler);
}

module.exports = { withVaultSettings, vaultSettingsReady, resolveVaultSettings, vaultUrl };
