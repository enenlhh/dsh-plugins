# Balance Line (`dsh-balance-line`)

[中文](./README.md) | **English**

Shows account **balances**, **API-key quotas**, **coding-plan quota**, or explicitly enabled **management-credential readings** (OpenAI organization month-to-date spend, MiniMax pay-as-you-go balance, New API account wallet) above the composer in [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/deepseek-harness). Ships 13 data sources: DeepSeek (API key and account sign-in), z.ai / GLM, Kimi / Moonshot, OpenCode Zen Go, Sub2API, New API, OpenAI, Volcengine, OpenRouter, SiliconFlow, MiniMax, StepFun and Xiaomi MiMo; the New API source works with compatible New API deployments.

## Features

- Recognized providers default to “Auto” and reuse existing DSH credentials; configuration is per provider, with model lists shown for reference only.
- Balances, used percentages, reset countdowns and SVG progress rings; amber at `>=80%` and red at `>=95%` by default (thresholds configurable, ring can be hidden).
- Volcengine account balance (`AvailableBalance` and cash split), with default refs, environment variables, or separate AK/SK ref overrides.
- OpenRouter account credits balance (`total_credits − total_usage`, USD, a negative remainder is shown as-is) and daily free-model requests (used/limit, reset at 00:00 UTC); auto-detected from an `openrouter` route id or an `openrouter.ai` endpoint.
- Opt-in OpenAI Admin mode for organization-level USD spend reported so far in the current UTC month (not a balance; never chosen by Auto).
- New API reads either the current inference key's allowance (or its spend when uncapped) or the site account wallet via access token + user ID (calibrated by the site's `quota_per_unit` and currency rate). Targets are isolated per account instance, so different gateways or keys never overwrite each other's readings.
- Credential boundary: automatic discovery reads only the owner provider's declared credential at the same origin; built-in default ref names are never sent to custom origins, and signed sources use only their declared key pairs.
- Request safety: every balance request rejects redirects and caps response bodies at 1 MiB; error details never echo response-body fragments, server messages or key fragments.
- Keeps the last successful reading marked stale with age and reason when a refresh fails for the same identity; RPC transport errors are also shown explicitly.
- Hover tooltips for source, mode, reset time and balance breakdown; follows DSH UI language (Chinese and English).
- Shows current account readings only — no per-turn cost attribution, price catalog, budgets or historical ledger.

## Installation

Requires **DSH `^0.4.0-rc.1`** (`engines.dsh`). Prebuilt bundles ship with the package, so no local build is needed. This package is published on npm — installing from npm is recommended; the GitHub monorepo subdirectory or a local clone also work as shown below.

### Install from npm

Web profile:

```bash
dsh plugin --profile web add dsh-balance-line
```

Desktop (application-owned) profile: in the app, open **Plugins → Add plugin**, enter `dsh-balance-line`, then install and enable; fully quit the app (`Cmd+Q`) and reopen it afterwards.

### Install from the GitHub monorepo subdirectory (Web profile)

The plugin lives in subdirectory `dsh-balance-line/`. Install specs must include the `path:` subdirectory fragment; do not use the bare repository root URL:

```bash
# Option A: branch install (convenient; floating branches do not offer one-click updates in DSH)
dsh plugin --profile web add github:enenlhh/dsh-plugins#path:/dsh-balance-line

# Option B: pin to a full 40-character commit SHA (enables in-app update by commit later; replace <40-char-commit>)
dsh plugin --profile web add "git+https://github.com/enenlhh/dsh-plugins.git#<40-char-commit>&path:/dsh-balance-line"
```

Restart the corresponding Web host after installation.

### Desktop (application-owned) profile

Desktop profiles are owned by the application — do not run `dsh plugin --profile desktop ...`. In the app, open **Plugins → Add plugin**, enter one of these specs, then install and enable:

```text
github:enenlhh/dsh-plugins#path:/dsh-balance-line
```

Or the pinned-commit form `git+https://github.com/enenlhh/dsh-plugins.git#<40-char-commit>&path:/dsh-balance-line`. Fully quit the app (`Cmd+Q`) and reopen it afterwards.

### Install from a local clone

Clone `https://github.com/enenlhh/dsh-plugins` and install the subdirectory by **absolute path** (`lib/` is committed):

```bash
dsh plugin --profile web add /absolute/path/dsh-plugins/dsh-balance-line
```

After editing local source files, run `npm run build` in this directory first to rebuild `lib/`.

See the [changelog](./CHANGELOG.md) for version history and [troubleshooting](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/troubleshooting.md) for diagnostics.

## Quick start

1. Open **Plugins → Balance Line → Configuration** (the plugin row configuration view).
2. Each provider has a row with a mode dropdown: “Auto”, a specific mode offered by that source (API key balance / API key quota / Coding Plan / management-key modes), or Hidden. Detected source and status appear inline; models and advanced overrides sit under “Advanced”.
3. Self-hosted Sub2API or New API relays: explicitly choose `Sub2API` or `New API` in Advanced → Source and reuse the provider endpoint or enter an instance URL. Unknown custom gateways are never auto-polled as Sub2API or New API; select a source manually when Auto reports no available source. Route ids containing `sub2api` or `newapi` suggest the matching source automatically.
4. Changes to mode, order, source, endpoint, credential ref, refresh or display options take effect when you click **Save settings**. **Reset** loads the last saved configuration; leaving the page discards the draft. Unsaved drafts never change the status line.
5. “Refresh now” queries **saved** settings without saving the draft. Errors appear inline and in the hover tooltip.

**A credential ref is a name, not a secret.** Refs must match `[A-Za-z_][A-Za-z0-9_]*` (e.g. `OAI_USAGE_READONLY`): start with a letter or underscore, followed by letters, digits or underscores — no hyphens, spaces or non-ASCII characters. Invalid ref names block saving and credential writes.

**Settings and credentials save separately.** “Save key now” and “Clear key now” act immediately on the DSH credential store and are not undone by settings Reset. Save settings after changing mode, source, endpoint or credential ref names before editing keys.

## Sources

| Source | Balance / spend | Coding plan windows | Primary credentials |
|---|---|---|---|
| DeepSeek official API key | CNY/USD balance | — | `DEEPSEEK_API_KEY` |
| DeepSeek account sign-in | CNY/USD recharge + bonus balance | — | Current Harness sign-in account |
| OpenRouter | Account credits remaining (USD, may be negative); daily free-model requests used/limit (reset at 00:00 UTC) | — | `OPENROUTER_API_KEY` (reuses the DSH provider credential) |
| Volcengine | Account balance (`AvailableBalance` / `CashBalance`) | Coding Plan and Agent Plan 5-hour, weekly and monthly windows | Console AK/SK: `VOLC_ACCESS_KEY` / `VOLC_SECRET_KEY` (override via `apiKeyRef` / `secretKeyRef`) |
| OpenAI official | Normal key has no balance endpoint; explicit Admin shows organization month-to-date USD spend (not a balance) | — | Dedicated manual `adminKeyRef`; Auto never reads a key |
| z.ai / GLM | Available balance (`api` mode, `availableBalance`) | 5h / 7d used % (default Auto mode) | `ZAI_API_KEY` etc. |
| Kimi / Moonshot | CNY balance | Kimi Code subscription windows | `MOONSHOT_API_KEY` / `KIMI_CODING_API_KEY` |
| OpenCode Zen Go | — | 5h / 7d / 30d used % | `OPENCODE_GO_API_KEY` / `OPENCODE_API_KEY` |
| Sub2API | Balance or key quota | Instance-dependent (e.g. 5h / 1d / 7d / 30d) | `SUB2API_API_KEY` and instance URL (route id or explicit source) |
| New API | “API key quota” shows current key allowance remaining (or cumulative spend when uncapped); “Account balance (access token)” shows site wallet balance (CNY/USD per site) | — | Key mode reuses inference key; wallet mode uses explicit `adminKeyRef` (access token) + numeric `userId`, instance URL required for both |
| SiliconFlow | Total account balance (CNY on `.cn` / USD on `.com`) | — | `SILICONFLOW_API_KEY` (reuses inference key) |
| MiniMax | Pay-as-you-go account balance (console Admin Key required) | Coding Plan 5h / 7d used % (`sk-api-` keys are refused in plan mode) | Plan uses `MINIMAX_API_KEY`; pay-as-you-go uses explicit `adminKeyRef` (Admin Key) |
| StepFun | Account balance (with cash / voucher split) | Step Plan 5h / 7d or credit-bucket (`credits`) windows | `STEPFUN_API_KEY` (reuses inference key) |
| Xiaomi MiMo | Pay-as-you-go available balance (fixed official host) | Token Plan credits window (fixed `token-plan-cn.xiaomimimo.com`) | `MIMO_API_KEY` / `MIMO_TOKEN_PLAN_API_KEY` (or route id / endpoint auto-detection) |

**DeepSeek sign-in vs API key**: `deepseek-account` reads through the Harness account service and never falls back to `DEEPSEEK_API_KEY`; `deepseek-official` reads API key balance. Their caches are independent.

**OpenAI official**: Auto and normal API key modes only show the capability limitation and link to [official billing](https://platform.openai.com/settings/organization/billing/overview). For organization spend:

1. An organization owner creates a dedicated key in [Admin keys](https://platform.openai.com/settings/organization/admin-keys) with minimal read-only Usage permission.
2. Select “Organization spend (Admin Key)” on the provider row, enter a dedicated `adminKeyRef` and save settings, then save the key.
3. Data comes from the official Costs API (fixed `https://api.openai.com/v1/organization/costs`, redirects rejected): **organization-wide USD spend reported so far in the current UTC month** — not a balance, not current project/session spend, and not a final invoice; reporting can lag.

**New API's two modes measure different things**:
- A `sk-` inference key in New API can have its own quota cap or be “unlimited” against the account wallet. “API key quota” (`api`) reads **this key's allowance** using the inference key: remaining USD when capped, or `Used $X` (with an explanatory tooltip) when uncapped — it never presents it as the account wallet balance.
- “Account balance (access token)” (`admin`) requires a system access token from the New API site's user settings and your **numeric user ID** (digits only, not your username). Enter `adminKeyRef` (e.g. `MY_RELAY_TOKEN`) and User ID in Advanced, save settings, then paste and save the token. Before reading `/api/user/self`, the plugin calls the site's public `/api/status` to read `quota_per_unit` and currency/exchange rate so CNY sites are not mislabelled as USD.
- Both inherited and manually entered URLs retain site paths. For example, `https://gateway.example/team/v1` uses the site `https://gateway.example/team`.
- New API is never auto-applied to unknown gateways; pick `New API` under Advanced → Source (or use a route id containing `newapi`).

**MiniMax plans vs pay-as-you-go**: `coding-plan` expects a plan key (`sk-cp-`) and refuses pay-as-you-go keys (`sk-api-` prefix) before sending any request, because the plan endpoint answers pay-as-you-go keys with a misleading “100% remaining” window. Pay-as-you-go balance needs a dedicated console Admin Key in “Balance (Admin Key)” mode with its own `adminKeyRef`; this Admin key is only ever sent to official MiniMax origins (`api.minimax.cn` or `api.minimax.io`), never to third-party gateways.

**Credential ownership.** The plugin automatically uses a provider’s `apiKeyEnv` only when the query matches its declared origin, including scheme, hostname and port. If `baseURL` is missing, only an independently identified built-in endpoint can establish a match. To use a different custom origin, set its `apiKeyRef` explicitly. Native DeepSeek and other routes use their own credential references. Volcengine uses the configured AK/SK pair.

See the [adapter guide](./docs/adapters.md) for endpoints and field semantics. Percentages mean **used**.

## Volcengine configuration

Volcengine's balance API authenticates with a signed **Access Key / Secret Key pair**, not a bearer inference token.

1. **Get keys**: in the Volcengine console go to **Access Control (IAM) → Key Management (密钥管理)** and create an Access Key ID and Secret Access Key. **Ark inference keys (`VOLCES_API_KEY`) cannot query balances or plan quota** and are never read by the plugin.
2. **Permissions**: account balance requires read-only billing permission (e.g. `BillingReadOnlyAccess`); Ark plan quota also requires the AK/SK to have Ark OpenAPI (plan usage query) permission. Use a dedicated least-privilege sub-user, never a root full-privilege AK/SK pair.
3. **Same account**: the AK and SK must belong to the same Volcengine account, or signing authentication fails.
4. **Ways to supply keys**:
   - **In settings**: expand Advanced on the route row (e.g. `volces`) — Auto resolves `Volcengine 火山引擎` (or choose it manually in Source). Paste into `Access Key ID` and `Secret Access Key` and click Save for each; default ref names are `VOLC_ACCESS_KEY` and `VOLC_SECRET_KEY`.
   - **Environment variables**: expose `VOLC_ACCESS_KEY` and `VOLC_SECRET_KEY` to the host process (when the platform credential service is available, its store takes precedence).
   - **Custom ref names**: Advanced → Credential name (`apiKeyRef`, default `VOLC_ACCESS_KEY`) and Secret Key credential name (`secretKeyRef`, default `VOLC_SECRET_KEY`) override either half independently. **Save settings after changing any ref name before saving keys into it.** If you change the AK ref to another account's key, update the SK ref to match so both halves belong to the same account.
5. **Fixed official endpoint**: balance calls fixed `https://billing.volcengineapi.com` (`QueryBalanceAcct`); plan quota calls fixed control plane `https://open.volcengineapi.com` (`GetCodingPlanUsage` for Coding Plan, `GetAFPUsage` for Agent Plan), both using AK/SK V4 signatures and rejecting redirects. Balance uses GET. Plan requests use POST with a fixed `{}` body. The settings page **hides the Endpoint editor** for Volcengine and shows the actual fixed endpoint for the current mode.
6. **Auto-detection rules**: source auto-detection still matches only exact route ids `volces` / `volcengine` (case-insensitive) or official hosts under `*.volces.com` / `*.volcengineapi.com`; third-party relay names like `doubao-relay` do not auto-bind. Once mapped to Volcengine, `auto` mode follows the endpoint path: `/api/coding` or `/api/plan` reads the corresponding plan quota, while `/api/v3` reads account balance. Route ids containing `coding` / `agent-plan` also select plan mode.
7. **Plan semantics and verification**: manual “Coding Plan” mode reads Coding Plan by default (`session`/`weekly`/`monthly`); an `/api/plan` endpoint path or `agent-plan`/`afp` route id reads Agent Plan (5h / weekly / monthly buckets, skipping daily tiers and tiers with an explicit numeric quota <= 0). Percentages are **used %**; an account without that subscription yields an error rather than a fake 0%. Plan control-plane calls sign for `cn-beijing`. All requests use `redirect: 'error'` and whitelist-only error codes (never server `Message` or key fragments). Plan POST signing is verified byte-for-byte against official `volc-sdk-golang` known-answer vectors; live account checks remain in the backlog.

## Refresh and credential storage

The host schedules a refresh 2 seconds after a turn ends with a 5-minute fallback timer; the browser reads the Host snapshot every 30 seconds. Minimum interval between successful refreshes defaults to 60 seconds; explicit refreshes bypass it, and retries after failures are not rate-limited by the success interval.

The plugin sends only normalized readings, candidate ref names and credential status flags over RPC to your local browser — never secret values. Key storage belongs to DSH's credential service. When the platform credential service answers normally, its result (including “not configured”) is authoritative; only when that service is missing or throws does the plugin fall back to host `process.env` variables (labelled `env (direct)`). It never parses `.credentials.yaml` itself.

## Known limitations

- **Account scope**: targets and caches are isolated per **account instance** — providers resolving to the same source, mode, effective origin and credential origin merge into one target; different gateway origins or explicit credential refs get distinct instance targets. The status line shows only the instance belonging to the current model's provider, not several accounts side by side.
- **Endpoints**: non-loopback `http://` custom gateways send Bearer credentials over plaintext HTTP (acceptable only on trusted local networks; use HTTPS on public endpoints).
- **Unverified live checks**: live Volcengine balance verification against your own console, OpenAI Admin organization totals reconciliation, and certain monthly/regional account checks remain for users to confirm (see [backlog](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/backlog.md)).
- No historical ledger, per-turn cost attribution, or click-to-open-settings on the status line.

## Development and verification

Development requires Node `>=24.11` (canonical `.node-version` `24.22.2`; runtime `engines.node` `>=20`) and **npm `11.17.0`** (matching `packageManager` exactly — `verify:metadata` checks `npm --version`).

Run in this directory:

```bash
npm ci
npm run verify
# Or run the offline prebuilt smoke script alone:
npm run smoke:runtime
```

`npm run verify` runs `verify:metadata`, `typecheck`, `build`, `test`, `verify:artifacts` and `verify:package` — all offline, never publishing and never calling real provider APIs. The three `lib/` bundles are committed alongside source; `verify:artifacts` rebuilds into a temporary directory and compares bytes against `lib/` (independent of `git diff HEAD`).

Further reading: [development guide](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/development.md), [architecture](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/architecture.md), [platform notes](https://github.com/enenlhh/dsh-plugins/blob/main/dsh-balance-line/docs/platform-notes.md).

## Credits and license

Released under the [MIT license](./LICENSE). Early code derives from [takboo/dsh-usage-state](https://github.com/takboo/dsh-usage-state) (takboo, MIT); the MIT license permits modification and redistribution, and the original copyright notice is retained in `LICENSE`. Data-source behavior was informed by [dsh-cost-meter](https://github.com/Han-1413141/dsh-cost-meter) (Han-1413141, MIT) and [pi-new-api-balance](https://github.com/q107580018/pi-new-api-balance) (mr_qiu_2026, MIT; New API `quota_per_unit`/currency calibration and unlimited-cap sentinel handling). Host capabilities (settings, credentials, RPC, slots, theme tokens) come from DSH; UI controls are plugin-owned. Report issues to this repository's [Issues](https://github.com/enenlhh/dsh-plugins/issues).
