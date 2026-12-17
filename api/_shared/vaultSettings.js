// Optional: app settings that point at an Azure Key Vault. Static Web Apps resolves
// @Microsoft.KeyVault(SecretUri=...) references only for its own sign-in settings, not for the managed functions
// (Microsoft Learn, "Securing authentication secrets in Azure Key Vault"), so the code would see the reference
// text. Every Function's index.js ends with `module.exports = withVaultSettings(module.exports)`; before the first
// request of an instance, each such setting is read from the vault, signed in as the site's Entra app
// (AAD_CLIENT_ID and AAD_CLIENT_SECRET, which sign-in needs anyway; role Key Vault Secrets User on the vault) in
// the tenant KEY_VAULT_TENANT_ID. Without references nothing happens. Limit: a secret replaced in the vault arrives
// at the next cold start or app setting change. SETUP.md, "Keys in Azure Key Vault".
const PREFIX = "@Microsoft.KeyVault(";
const REF = /^@Microsoft\.KeyVault\(SecretUri=(https:\/\/[a-z0-9-]+\.vault\.azure\.net\/secrets\/[A-Za-z0-9-]+)(?:\/([A-Za-z0-9]*))?\/?\)$/;

function vaultUrl(reference) {
  const m = REF.exec(String(reference).trim());
  return m ? `${m[1]}${m[2] ? `/${m[2]}` : ""}?api-version=7.4` : null;
}

async function vaultToken(env, fetchImpl) {
  if (!env.KEY_VAULT_TENANT_ID) throw new Error("App settings point at Key Vault, but KEY_VAULT_TENANT_ID is not set");
  const res = await fetchImpl(`https://login.microsoftonline.com/${env.KEY_VAULT_TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: env.AAD_CLIENT_ID || "",
      client_secret: env.AAD_CLIENT_SECRET || "",
      scope: "https://vault.azure.net/.default",
    }),
  });
  if (!res.ok) throw new Error(`Key Vault sign-in failed: HTTP ${res.status}`);
  return (await res.json()).access_token;
}

async function resolveVaultSettings(env = process.env, fetchImpl = fetch) {
  const refs = Object.keys(env).filter((k) => typeof env[k] === "string" && env[k].startsWith(PREFIX));
  if (!refs.length) return [];
  const token = await vaultToken(env, fetchImpl);
  await Promise.all(refs.map(async (name) => {
    const url = vaultUrl(env[name]);
    if (!url) throw new Error(`App setting ${name}: not a valid Key Vault reference`);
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
