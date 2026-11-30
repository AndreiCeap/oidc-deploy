import { test } from "node:test";
import assert from "node:assert/strict";
import { run } from "./deploy.ts";

const WEBHOOK = "https://discord.com/api/webhooks/123/fake-token-value";
const env = {
  ONECLAW_AGENT_ID: "00000000-0000-0000-0000-000000000001",
  ONECLAW_OIDC_AUDIENCE: "https://github.com/AndreiCeap/oidc-deploy",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://gh.example/token?x=1",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "gh-request-token",
  GITHUB_SHA: "abcdef1234567",
  GITHUB_REPOSITORY: "AndreiCeap/oidc-deploy",
};

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });

// Routes by URL; `overrides` replaces a route's response.
function mockFetch(overrides: Record<string, Response> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const key = url.startsWith("https://gh.example") ? "gh"
      : url.endsWith("/v1/auth/agent-token") ? "token"
      : url.endsWith("/secrets/ci/deploy-webhook") ? "secret"
      : url.endsWith("/secrets/prod/db-password") ? "prod"
      : url === WEBHOOK ? "discord" : "unknown";
    if (overrides[key]) return overrides[key];
    return ({
      gh: () => json(200, { value: "gh-oidc-jwt" }),
      token: () => json(200, { access_token: "agent-jwt", vault_ids: ["vault-1"] }),
      secret: () => json(200, { value: WEBHOOK }),
      prod: () => json(403, { detail: "no policy" }),
      discord: () => json(204, null),
      unknown: () => json(500, {}),
    } as Record<string, () => Response>)[key]();
  }) as typeof fetch;
  return { fn, calls };
}

test("happy path: OIDC exchange, masked secret, deploy, out-of-scope 403", async () => {
  const { fn, calls } = mockFetch();
  const lines: string[] = [];
  await run(env, fn, (l) => lines.push(l));

  assert.equal(calls[0].url, "https://gh.example/token?x=1&audience=https%3A%2F%2Fgithub.com%2FAndreiCeap%2Foidc-deploy");
  assert.deepEqual(JSON.parse(calls[1].init!.body as string), { agent_id: env.ONECLAW_AGENT_ID, oidc_token: "gh-oidc-jwt" });
  assert.equal((calls[2].init!.headers as Record<string, string>).Authorization, "Bearer agent-jwt");
  assert.match(calls[2].url, /\/v1\/vaults\/vault-1\/secrets\/ci\/deploy-webhook$/);
  assert.match(JSON.parse(calls[3].init!.body as string).content, /abcdef1/);
  // The value appears only in the add-mask command, which the runner swallows.
  assert.equal(lines[1], `::add-mask::${WEBHOOK}`);
  assert.ok(lines.filter((l) => l.includes(WEBHOOK)).length === 1);
  assert.match(lines.at(-1)!, /403 Forbidden, as expected/);
});

test("402 stops the run without retrying", async () => {
  const { fn, calls } = mockFetch({ token: json(402, { detail: "quota" }) });
  await assert.rejects(run(env, fn, () => {}), /402.*do not retry/);
  assert.equal(calls.length, 2);
});

test("rejected OIDC token surfaces the 1Claw detail", async () => {
  const { fn } = mockFetch({ token: json(401, { detail: "audience mismatch" }) });
  await assert.rejects(run(env, fn, () => {}), /agent-token: HTTP 401 - audience mismatch/);
});

test("fails if the out-of-scope path is readable, without printing it", async () => {
  const { fn } = mockFetch({ prod: json(200, { value: "s3cret-db-pass" }) });
  const lines: string[] = [];
  await assert.rejects(run(env, fn, (l) => lines.push(l)), (e: Error) => !e.message.includes("s3cret") && /wider than ci/.test(e.message));
  assert.ok(!lines.some((l) => l.includes("s3cret")));
});

test("non-https webhook value is refused and not echoed", async () => {
  const { fn, calls } = mockFetch({ secret: json(200, { value: "http://evil.example/x" }) });
  await assert.rejects(run(env, fn, () => {}), (e: Error) => !e.message.includes("evil") && /not an https URL/.test(e.message));
  assert.equal(calls.length, 3);
});
