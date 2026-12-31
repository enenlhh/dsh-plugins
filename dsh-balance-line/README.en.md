# Balance Line (`dsh-balance-line`)

[中文](./README.md) | **English**

Shows account **balances**, **coding-plan quota**, or explicitly enabled **OpenAI organization month-to-date spend** above the composer in [DSH (DeepSeek Harness)](https://github.com/deepseek-ai/deepseek-harness). Sources: DeepSeek (API key and account sign-in), OpenRouter, Volcengine, z.ai / GLM, Kimi / Moonshot, OpenCode Zen Go, Sub2API and OpenAI (Admin).

## Features

- Recognized providers default to “Auto” and reuse existing DSH credentials; configuration is per provider, with model lists shown for reference only.
- Balances, used percentages, reset countdowns and SVG progress rings; amber at `>=80%` and red at `>=95%` by default (thresholds configurable, ring can be hidden).
- Volcengine account balance (`AvailableBalance` and cash split), with default refs, environment variables, or separate AK/SK ref overrides.
- OpenRouter account credits balance (`total_credits − total_usage`, USD, a negative remainder is shown as-is) and daily free-model requests (used/limit, reset at 00:00 UTC); auto-detected from an `openrouter` route id or an `openrouter.ai` endpoint.
- Opt-in OpenAI Admin mode for organization-level USD spend reported so far in the current UTC month (not a balance; never chosen by Auto).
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
2. Each provider has a row with a mode dropdown: “Auto”, supported balance / account balance / Coding Plan mode, or Hidden. Detected source and status appear inline; models and advanced overrides sit under “Advanced”.
3. Self-hosted Sub2API: explicitly choose `Sub2API` in Advanced → Source and reuse the provider endpoint or enter an instance URL. Unknown custom gateways are not polled as Sub2API automatically (most relays do not implement `/v1/usage`); select a source manually when Auto cannot identify one.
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
| Volcengine | Account balance (`AvailableBalance` / `CashBalance`), balance only | — | Console AK/SK: `VOLC_ACCESS_KEY` / `VOLC_SECRET_KEY` (override via `apiKeyRef` / `secretKeyRef`) |
| OpenAI official | Normal key has no balance endpoint; explicit Admin shows organization month-to-date USD spend (not a balance) | — | Dedicated manual `adminKeyRef`; Auto never reads a key |
| z.ai / GLM | — | 5h / 7d used % | `ZAI_API_KEY` etc. |
| Kimi / Moonshot | CNY balance | Kimi Code subscription windows | `MOONSHOT_API_KEY` / `KIMI_CODING_API_KEY` |
| OpenCode Zen Go | — | 5h / 7d / 30d used % | `OPENCODE_GO_API_KEY` / `OPENCODE_API_KEY` |
| Sub2API | Balance or key quota | Instance-dependent (e.g. 5h / 1d / 7d / 30d) | `SUB2API_API_KEY` and instance URL (route id or explicit source) |

**DeepSeek sign-in vs API key**: `deepseek-account` reads through the Harness account service and never falls back to `DEEPSEEK_API_KEY`; `deepseek-official` reads API key balance. Their caches are independent.

**OpenAI official**: Auto and normal API key modes only show the capability limitation and link to [official billing](https://platform.openai.com/settings/organization/billing/overview). For organization spend:

1. An organization owner creates a dedicated key in [Admin keys](https://platform.openai.com/settings/organization/admin-keys) with minimal read-only Usage permission.
2. Select “Organization spend (Admin Key)” on the provider row, enter a dedicated `adminKeyRef` and save settings, then save the key.
3. Data comes from the official Costs API (fixed `https://api.openai.com/v1/organization/costs`, redirects rejected): **organization-wide USD spend reported so far in the current UTC month** — not a balance, not current project/session spend, and not a final invoice; reporting can lag.

**Credential ownership and custom-origin boundary**: automatic credential discovery reads only the owner provider's declared `apiKeyEnv` at the matching origin and never aggregates keys from other routes of the same source. When a provider points at a custom origin (not an official default/mirror origin), only an explicit `apiKeyRef` (or the owner's own declared ref matching that origin) is used — built-in default env names such as `DEEPSEEK_API_KEY` are never sent to custom origins. Signed sources use only their declared AK/SK refs and never treat an inference key such as `VOLCES_API_KEY` as an Access Key.

See the [adapter guide](./docs/adapters.md) for endpoints and field semantics. Percentages mean **used**.

## Volcengine configuration

Volcengine's balance API authenticates with a signed **Access Key / Secret Key pair**, not a bearer inference token.

1. **Get keys**: in the Volcengine console go to **Access Control (IAM) → Key Management (密钥管理)** and create an Access Key ID and Secret Access Key. **Ark inference keys (`VOLCES_API_KEY`) cannot query balances** and are never read by the plugin.
2. **Least privilege**: create a dedicated IAM sub-user with read-only billing permission only (e.g. `BillingReadOnlyAccess`); do not use a root-account full-privilege AK/SK pair.
3. **Same account**: the AK and SK must belong to the same Volcengine account, or signing authentication fails.
4. **Ways to supply keys**:
   - **In settings**: expand Advanced on the route row (e.g. `volces`) — Auto resolves `Volcengine 火山引擎` (or choose it manually in Source). Paste into `Access Key ID` and `Secret Access Key` and click Save for each; default ref names are `VOLC_ACCESS_KEY` and `VOLC_SECRET_KEY`.
   - **Environment variables**: expose `VOLC_ACCESS_KEY` and `VOLC_SECRET_KEY` to the host process (when the platform credential service is available, its store takes precedence).
   - **Custom ref names**: Advanced → Credential name (`apiKeyRef`, default `VOLC_ACCESS_KEY`) and Secret Key credential name (`secretKeyRef`, default `VOLC_SECRET_KEY`) override either half independently. **Save settings after changing any ref name before saving keys into it.** If you change the AK ref to another account's key, update the SK ref to match so both halves belong to the same account.
5. **Fixed official endpoint**: balance queries always call `https://billing.volcengineapi.com` (`QueryBalanceAcct`, `2022-01-01`). The settings page **hides the Endpoint editor** for Volcengine, and model endpoint edits do not clear Volcengine cached balance identity.
6. **Auto-detection rules**: Auto matches only exact route ids `volces` / `volcengine` (case-insensitive) or official Volcengine endpoint hosts under `*.volces.com` / `*.volcengineapi.com` (e.g. `ark.cn-beijing.volces.com`). Third-party relays named `doubao-relay` etc. **do not** automatically bind to your local official Volcengine balance.
7. **Scope and verification status**: balance only (Ark Coding Plan / Agent Plan quota windows are not queried). Signing is tested against fixed known-answer vectors and fake-fetch flows; confirm live readings in your own account via **Refresh now** in settings. Balance requests use `redirect: 'error'`, and error details carry only whitelist-filtered error codes — never server `Message` text or key fragments.

## Refresh and credential storage

The host schedules a refresh 2 seconds after a turn ends with a 5-minute fallback timer; the browser reads the Host snapshot every 30 seconds. Minimum interval between successful refreshes defaults to 60 seconds; explicit refreshes bypass it, and retries after failures are not rate-limited by the success interval.

The plugin sends only normalized readings, candidate ref names and credential status flags over RPC to your local browser — never secret values. Key storage belongs to DSH's credential service. When the platform credential service answers normally, its result (including “not configured”) is authoritative; only when that service is missing or throws does the plugin fall back to host `process.env` variables (labelled `env (direct)`). It never parses `.credentials.yaml` itself.

## Known limitations

- **Account scope**: one target per `source+mode`, owned by the first matching provider; concurrent multi-account display for the same source is not supported.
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

Released under the [MIT license](./LICENSE). Early code derives from [takboo/dsh-usage-state](https://github.com/takboo/dsh-usage-state) (takboo, MIT); the MIT license permits modification and redistribution, and the original copyright notice is retained in `LICENSE`. Data-source behavior was informed by [dsh-cost-meter](https://github.com/Han-1413141/dsh-cost-meter) (Han-1413141, MIT). Host capabilities (settings, credentials, RPC, slots, theme tokens) come from DSH; UI controls are plugin-owned. Report issues to this repository's [Issues](https://github.com/enenlhh/dsh-plugins/issues).
