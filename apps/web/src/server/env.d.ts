// Optional configuration. Required secrets are declared under `secrets.required` in
// wrangler.jsonc, which is what `wrangler types` generates the rest of `Cloudflare.Env` from.
declare namespace Cloudflare {
	interface Env {
		/** Opt-in fixed Flows staging release pilot scope; absent in deployment configuration. */
		AGENTS_RELEASE_PILOT?: string;
		AGENTS_RELEASE_PILOT_SCRIPTED?: string;
		AGENTS_RELEASE_LINKS?: string;
		AGENTS_RELEASE_LINK_KEY_A?: string;
		AGENTS_RELEASE_LINK_KEY_B?: string;
		/** Private two-session Devin observer pilot configuration and read token; deployment secrets. */
		AGENTS_DEVIN_WATCHDOG?: string;
		AGENTS_DEVIN_WATCHDOG_TOKEN?: string;
		/** Draft staging-only dispatcher opt-in and separate send credential; unset by default. */
		AGENTS_DEVIN_DISPATCHER?: string;
		AGENTS_DEVIN_MESSAGE_SENDER?: string;
		AGENTS_DEVIN_MESSAGE_SENDER_TOKEN?: string;
		/** Draft staging-only Track admission read for the dispatcher lanes, and its read token; unset by default. */
		AGENTS_DEVIN_TRACK_HOOK?: string;
		AGENTS_DEVIN_TRACK_READ_TOKEN?: string;
		EXTERNAL_MCP?: string;
		/**
		 * "1" offers the code-reading tools (AGT-324) to tokens with `agents:code`: list_code_repositories
		 * and read_file. Off by default.
		 */
		CODE_MCP?: string;
		/** "1" adds read_pull_request and read_pull_request_diff, where CODE_MCP is on. Off by default. */
		CODE_MCP_PULLS?: string;
		/** GitHub accounts, comma-separated, the code tools' instructions name (AGT-324). */
		CODE_MCP_OWNERS?: string;
		/**
		 * Tests-only: the wall-clock millisecond time external MCP quota tests pin the limiter
		 * to. Honored only where AGENTS_TEST_HARNESS is also set, and ignored with an error
		 * logged anywhere else. Never set it in a deployment.
		 */
		EXTERNAL_MCP_RATE_LIMIT_NOW?: string;
		/**
		 * Tests-only: the wall-clock millisecond time the in-isolate auth limiter is pinned to.
		 * Honored only where AGENTS_TEST_HARNESS is also set, and ignored with an error logged
		 * anywhere else. Never set it in a deployment.
		 */
		AUTH_RATE_LIMIT_NOW?: string;
		/** Tests-only: marks the test harness's deployments, never set in a real one. */
		AGENTS_TEST_HARNESS?: string;
		/** `1` accepts OAuth Client ID Metadata Documents beside dynamic registration. */
		OAUTH_CIMD?: string;
		/** Public URL of the app. Inferred from the request when unset. */
		BETTER_AUTH_URL?: string;
		GITHUB_CLIENT_ID?: string;
		GITHUB_CLIENT_SECRET?: string;
		/**
		 * An OpenID Connect provider to sign in through: its issuer URL and this deployment's client
		 * id and secret there. Needs all three. See docs/self-hosting.md.
		 */
		OIDC_ISSUER?: string;
		OIDC_CLIENT_ID?: string;
		OIDC_CLIENT_SECRET?: string;
		/** What the sign-in button calls it, as in "Continue with Gateweave". */
		OIDC_PROVIDER_NAME?: string;
		/**
		 * Who email comes from, such as `Gateweave Agents <agents@example.com>`. The domain must be
		 * onboarded to Cloudflare Email Sending. Email is off when unset.
		 */
		EMAIL_FROM?: string;
		/**
		 * Where someone can ask for access once the server's owner has closed sign-up: an https
		 * address. The sign-in pages then show "Ask for access", linking to it. Nothing is shown
		 * when it is unset or is not an https address.
		 */
		SIGN_UP_REQUEST_URL?: string;
		/**
		 * The addresses of this deployment's legal pages, linked from the sign-in pages and the
		 * workspace menu. Each is left out when unset, or when it is not an http(s) address.
		 */
		LEGAL_NOTICE_URL?: string;
		PRIVACY_POLICY_URL?: string;
		TERMS_URL?: string;
		/**
		 * The GitHub App that reads repositories (see docs/github-app.md). Connecting GitHub is off
		 * unless all six are set.
		 */
		GITHUB_APP_ID?: string;
		GITHUB_APP_SLUG?: string;
		GITHUB_APP_CLIENT_ID?: string;
		GITHUB_APP_CLIENT_SECRET?: string;
		GITHUB_APP_PRIVATE_KEY?: string;
		GITHUB_APP_WEBHOOK_SECRET?: string;
		/**
		 * Encrypts what workspaces entrust to the server, such as model provider keys: at least 32
		 * random bytes, base64 (`openssl rand -base64 32`). When unset, they are encrypted under a
		 * key derived from BETTER_AUTH_SECRET instead (packages/registry/src/secrets.ts). Never
		 * change it once keys are saved: they cannot be opened without it, and a workspace that
		 * holds what it encrypted keeps nothing new until it is back.
		 */
		SECRETS_KEY?: string;
		/**
		 * `off` keeps the server from encrypting under a key derived from BETTER_AUTH_SECRET: without
		 * a SECRETS_KEY it then keeps no secrets, as a server without one did before there was such a key.
		 */
		SECRETS_FROM_AUTH_SECRET?: string;
		/**
		 * The AI Gateway that agents' model calls go through, as
		 * `https://gateway.ai.cloudflare.com/v1/<account id>/<gateway id>`. Calls go straight to the
		 * providers when unset. Each call still carries the workspace's own key.
		 */
		AI_GATEWAY_URL?: string;
		/** The gateway's token, when it is an authenticated gateway. */
		AI_GATEWAY_TOKEN?: string;
		/**
		 * A Cloudflare API token with Workers AI permission. Workers AI is offered to every workspace
		 * only when this is set (with an account, below), and this deployment's Cloudflare account
		 * pays for its runs. Never put it in wrangler.jsonc.
		 */
		WORKERS_AI_TOKEN?: string;
		/**
		 * The Cloudflare account that pays for Workers AI. Taken from AI_GATEWAY_URL when unset.
		 */
		CLOUDFLARE_ACCOUNT_ID?: string;
		/**
		 * The ids of the workspaces that may use Workers AI, separated by commas or spaces. Every
		 * workspace may when unset; `sandbox` invites those SANDBOX_WORKSPACES invites.
		 */
		WORKERS_AI_WORKSPACES?: string;
		/** US dollars each workspace may spend on Workers AI in a day (UTC). No limit when unset. */
		WORKERS_AI_DAILY_DOLLARS?: string;
		/**
		 * The ids of the workspaces that may use sandboxes, separated by commas or spaces, when the
		 * deployment binds SANDBOX. Every workspace may when unset; Gateweave Cloud invites them.
		 */
		SANDBOX_WORKSPACES?: string;
		/** Minutes of sandbox time each workspace may use in a day (UTC). No limit when unset. */
		SANDBOX_DAILY_MINUTES?: string;
		/** Minutes of sandbox time each workspace may use in a month (UTC). No limit when unset or empty. */
		SANDBOX_MONTHLY_MINUTES?: string;
		/**
		 * US dollars the deployment may spend on sandboxes in a month (UTC), priced at the most their
		 * machine costs (SANDBOX_SECOND_PRICE in packages/model). No limit when unset.
		 */
		SANDBOX_MONTHLY_BUDGET?: string;
		/**
		 * Who hears when sandboxes have spent 80% and then all of the monthly budget. Needs email
		 * (EMAIL_FROM). Keep it a secret, so the address stays out of the repository.
		 */
		SANDBOX_ALERT_EMAIL?: string;
		/**
		 * `1` to treat the review replay gate as not passed on this deployment: the ready-made
		 * Review pull requests setup is refused, whatever `REVIEW_GATE` records. Unset, the recorded
		 * gate decides. It can only close the gate, never open it.
		 */
		REVIEW_GATE_UNPASSED?: string;
		/**
		 * `1` to let through the turns of agents set to work on a repository's files without a
		 * sandbox. Unset everywhere for now: no form offers that setting, and the turns
		 * have no file tools yet, so the registry refuses them unless this says otherwise.
		 */
		FILES_ONLY_RUNS?: string;
		/**
		 * Where a workspace asks for an invitation to Workers AI or sandboxes, when the server offers
		 * them by invitation: an email address or an https URL. Settings > Models links to it.
		 */
		INVITATION_CONTACT?: string;
		/** Minutes without a request after which a sandbox stops (5 when unset). */
		SANDBOX_IDLE_MINUTES?: string;
		/**
		 * US dollars a turn reserves against the workspace's model-key and Workers AI caps: the
		 * next model request is refused once the metered cost reaches it. No reservation when unset.
		 */
		SANDBOX_TURN_COST?: string;
		/**
		 * Seconds a turn reserves at sandbox admission, including projected idle time in the
		 * current period. No reservation when unset.
		 */
		SANDBOX_TURN_SECONDS?: string;
		/**
		 * How tool calls to destinations the agent learned only from outside content are treated:
		 * `log` (the default) lets them run and counts them on the run page, `enforce` returns a
		 * tool error before the call runs. See docs/self-hosting.md.
		 */
		TARGET_RULE?: string;
		/**
		 * `1` turns the deployment into the public demo: made-up data, scripted answers, no
		 * sign-up. The demo Wrangler environment sets it; leave it unset everywhere else.
		 */
		AGENTS_DEMO?: string;
		/** `1` turns flows on. Never set in production. */
		FLOWS?: string;
		/** Walks flow runs (`server/flows`); bound only where flows are tried. */
		FLOW?: Workflow<import("./flows/workflow").FlowParams>;
		/**
		 * `1` lets owners and admins download their workspace as a file, from its settings
		 * (docs/workspace-export.md). Off when unset.
		 */
		AGENTS_WORKSPACE_EXPORT?: string;
		/**
		 * The exact HTTPS origin of the Gateweave Mail deployment whose signed events a drafting agent
		 * takes, with no trailing slash. Read by the conversation's agent (packages/runtime).
		 */
		AGENTS_MAIL_ORIGIN?: string;
		/**
		 * The jurisdiction Cloudflare keeps each workspace's Durable Objects in, such as `eu`: new
		 * workspaces are made there and the daily run moves older ones ("Where a workspace lives" in
		 * docs/architecture.md). None when unset. Gateweave Cloud keeps them in the EU.
		 */
		DURABLE_OBJECT_JURISDICTION?: string;
	}
}
