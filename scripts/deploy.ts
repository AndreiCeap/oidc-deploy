// Keyless deploy: GitHub OIDC token -> 1Claw agent JWT -> ci/** secret -> Discord webhook.
import { fileURLToPath } from "node:url";

type Env = Record<string, string | undefined>;
type Log = (line: string) => void;

const DEPLOY_SECRET = "ci/deploy-webhook";
const OUT_OF_SCOPE = "prod/db-password"; // the agent's policy covers ci/** only

function need(env: Env, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

async function call(fetchFn: typeof fetch, url: string, init: RequestInit, what: string): Promise<Response> {
  const res = await fetchFn(url, init);
  if (res.status === 402) throw new Error(`${what}: HTTP 402 (quota or payment). Stopping, do not retry.`);
  return res;
}

async function fail(res: Response, what: string): Promise<never> {
  const body = await res.json().catch(() => ({}));
  throw new Error(`${what}: HTTP ${res.status}${body?.detail ? ` - ${body.detail}` : ""}`);
}

export async function run(env: Env, fetchFn: typeof fetch = fetch, log: Log = console.log): Promise<void> {
  const base = env.ONECLAW_BASE_URL || "https://api.1claw.co";
  const agentId = need(env, "ONECLAW_AGENT_ID");
  const audience = need(env, "ONECLAW_OIDC_AUDIENCE");

  // 1. GitHub mints a short-lived OIDC token for this run (needs `permissions: id-token: write`).
  const ghUrl = `${need(env, "ACTIONS_ID_TOKEN_REQUEST_URL")}&audience=${encodeURIComponent(audience)}`;
  const gh = await fetchFn(ghUrl, { headers: { Authorization: `bearer ${need(env, "ACTIONS_ID_TOKEN_REQUEST_TOKEN")}` } });
  if (!gh.ok) throw new Error(`GitHub OIDC token: HTTP ${gh.status}`);
  const oidcToken = (await gh.json()).value as string;

  // 2. Swap it for a 1Claw agent JWT. Nothing long-lived is stored in GitHub.
  const tok = await call(fetchFn, `${base}/v1/auth/agent-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: agentId, oidc_token: oidcToken }),
  }, "1Claw agent-token");
  if (!tok.ok) await fail(tok, "1Claw agent-token");
  const { access_token, vault_ids } = await tok.json();
  const vaultId = env.ONECLAW_VAULT_ID || vault_ids?.[0];
  if (!vaultId) throw new Error("no vault: set ONECLAW_VAULT_ID or pin the agent with --vault-ids");
  log("1Claw: OIDC token exchanged for a short-lived agent JWT");

  const getSecret = (path: string) => call(fetchFn, `${base}/v1/vaults/${vaultId}/secrets/${path}`, {
    headers: { Authorization: `Bearer ${access_token}` },
  }, `read ${path}`);

  // 3. Fetch the webhook just in time and mask it before anything else can print it.
  const sec = await getSecret(DEPLOY_SECRET);
  if (!sec.ok) await fail(sec, `read ${DEPLOY_SECRET}`);
  const webhook = (await sec.json()).value as string;
  log(`::add-mask::${webhook}`);
  if (!webhook?.startsWith("https://")) throw new Error(`${DEPLOY_SECRET} is not an https URL`);
  log(`1Claw: read ${DEPLOY_SECRET} (masked)`);

  // 4. "Deploy": announce the commit on Discord.
  const sha = (env.GITHUB_SHA || "local").slice(0, 7);
  const hook = await fetchFn(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: `Deployed ${env.GITHUB_REPOSITORY || "oidc-deploy"}@${sha} with a keyless 1Claw OIDC login` }),
  });
  if (!hook.ok) throw new Error(`Discord webhook: HTTP ${hook.status}`);
  log(`Deploy: posted ${sha} to Discord`);

  // 5. Prove the scope: a path outside ci/** must be denied.
  const denied = await getSecret(OUT_OF_SCOPE);
  if (denied.ok) throw new Error(`${OUT_OF_SCOPE} was readable: the policy is wider than ci/**`);
  if (denied.status !== 403) await fail(denied, `read ${OUT_OF_SCOPE} (expected 403)`);
  log(`1Claw: read ${OUT_OF_SCOPE} -> 403 Forbidden, as expected (policy covers ci/** only)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run(process.env).catch((e) => {
    console.error(`::error::${e.message}`);
    process.exit(1);
  });
}
