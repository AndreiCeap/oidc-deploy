# oidc-deploy

> **Threat:** a CI secret leaks from repo settings or logs. **Result:** there is no 1Claw key in GitHub to leak, only a 5-minute JWT scoped to `ci/**`.

Keyless CI with [1Claw](https://1claw.co): this repo's GitHub Actions workflow pulls its deploy secret from a 1Claw vault
**without any 1Claw API key stored in GitHub**. The job asks GitHub for a short-lived OIDC token and exchanges it for a
1Claw agent JWT. The agent can read `ci/**` and nothing else.

![oidc-deploy demo: the keyless workflow, then the green Actions run and the Discord post](docs/demo.gif)

## How 1Claw is used

| What | File | 1Claw endpoint / feature |
|---|---|---|
| OIDC agent: logs in with GitHub's token, no key exists | `scripts/deploy.ts` step 2 | `POST /v1/auth/agent-token {agent_id, oidc_token}`, agent `auth_method: oidc_client_credentials` |
| Just-in-time secret read, masked in logs | `scripts/deploy.ts` step 3 | `GET /v1/vaults/:id/secrets/ci/deploy-webhook` |
| Deny-by-default path policy | `scripts/deploy.ts` step 5 | Policy `ci/**` read-only, so `prod/db-password` returns **403** |
| Short-lived, vault-pinned token | setup below | `--token-ttl 300`, `--vault-ids` |
| Quota safety | `scripts/deploy.ts` `call()` | A 402 stops the run with no retry |

```
GitHub runner ──OIDC token (aud = this repo URL)──▶ 1Claw /v1/auth/agent-token ──▶ agent JWT (5 min)
      │                                                                              │
      └──── POST "Deployed <sha>" ◀── Discord webhook ◀── GET secrets/ci/deploy-webhook ┘
```

## Demo

Run **Actions → deploy → Run workflow**. The log shows:

```
1Claw: OIDC token exchanged for a short-lived agent JWT
1Claw: read ci/deploy-webhook (masked)
Deploy: posted abc1234 to Discord
1Claw: read prod/db-password -> 403 Forbidden, as expected (policy covers ci/** only)
```

![Green GitHub Actions run, triggered by hand](docs/actions-run.png)

The message the run posted to Discord ([green run log](https://github.com/AndreiCeap/oidc-deploy/actions/runs/46459622244)):

![Discord message posted by the keyless deploy](docs/discord.png)

## Setup

You need the `1claw` CLI (`npm i -g @1claw/cli`), logged in as a human (`1claw login`).

```bash
# 1. Vault and the one secret the workflow needs (paste the Discord webhook URL, then Ctrl-D; keeps it out of shell history)
1claw vault create ci-deploy                     # note the vault ID
1claw secret set ci/deploy-webhook --vault <vault-id> --type note --stdin

# 2. An agent that logs in with GitHub OIDC instead of a key
1claw agent create oidc-deploy \
  --auth-method oidc_client_credentials \
  --oidc-issuer https://token.actions.githubusercontent.com \
  --oidc-client-id https://github.com/<owner>/oidc-deploy \
  --token-ttl 300 --vault-ids <vault-id>         # note the agent ID

# 3. Read-only access to ci/** and nothing else
1claw policy create --vault <vault-id> --principal-type agent --principal-id <agent-id> \
  --path 'ci/**' --permissions read
```

4. In GitHub, go to **Settings → Secrets and variables → Actions**. Add the repo secret `ONECLAW_AGENT_ID` and the repo variable `ONECLAW_VAULT_ID`.
5. Run the workflow from the Actions tab. It runs only when triggered by hand (`workflow_dispatch`).

Tests mock every HTTP call and use no packages: `npm test` (Node 22.18+ runs the `.ts` files directly).

## Security notes

- 1Claw checks the OIDC token's **issuer and audience**, but not its `sub` claim (repo or branch). The audience is a public
  string, so any GitHub workflow that also knows the agent ID could log in as this agent. That is why:
  - the agent ID is kept as a repo **secret**, which forks and pull requests from forks don't receive;
  - the agent can only **read `ci/**`**, is pinned to one vault, and its token lasts 5 minutes;
  - only low-value CI secrets belong behind it. Production credentials need an agent with stronger binding.
- Why not `1clawAI/1claw-action@v1`? The official Action authenticates with an `ocv_` API key stored as a GitHub secret.
  This repo shows the keyless alternative.
- The secret is masked with `::add-mask::` before anything else runs, and it is never printed or written to disk.
