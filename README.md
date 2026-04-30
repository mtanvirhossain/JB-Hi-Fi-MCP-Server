# JB Release Ops MCP

A secure MCP server for daily release automation.

## Purpose

This project is intentionally focused on three recurring workflows:

1. Post Azure DevOps or GitHub merge status updates into Teams environment channels.
2. Analyze Jira release scope and post release-readiness summaries into a Teams release channel.
3. Automated unattended posting via GitHub Actions workflows with duplicate protection and per-system routing.

## Active tool set

- `health_check`
- `plan_release_from_jira`
- `post_prod_release_announcement_to_teams_channel`
- `post_ado_deployment_status_to_teams_channel`
- `post_github_merge_status_to_teams_channel`
- `post_jira_release_readiness_to_teams_channel`

## Quick start

Prerequisites:

- Node.js 22+
- Jira credentials for release analysis
- Azure DevOps credentials for deployment status
- GitHub token for merge status
- Teams webhook URLs for the channels you want to post into

Install and run:

```bash
npm install
cp .env.example .env
npm run dev:mcp
```

Validate locally:

```bash
npm run check
npm run test:run
```

## Environment variables

See [.env.example](.env.example) for the full template.

### Core runtime

| Variable | Required | Purpose |
|---|---|---|
| `ALLOWED_HOSTS` | Yes | Host allowlist for all outbound calls |
| `NODE_ENV` | No | Runtime environment |
| `ENABLE_WRITE_ACTIONS` | For posting tools | Enables Teams posting |
| `ENABLE_PROD_WRITE_ACTIONS` | For PROD posting | Additional PROD gate |
| `TEAMS_USE_ADAPTIVE_CARD` | No | Use Adaptive Cards for Teams |
| `ENABLE_DUPLICATE_POST_GUARD` | No | Enable duplicate-post protection (default: true) |
| `DUPLICATE_POST_WINDOW_MINUTES` | No | Time window for duplicate detection (default: 180) |
| `DUPLICATE_POST_STATE_FILE` | No | State file path for post history (default: .cache/teams-post-state.json) |

### Jira

| Variable | Required | Purpose |
|---|---|---|
| `JIRA_BASE_URL` | Yes for Jira tools | Jira base URL |
| `JIRA_EMAIL` | Yes for Jira tools | Jira service account email |
| `JIRA_API_TOKEN` | Yes for Jira tools | Jira API token |
| `JIRA_FIELD_STORY_POINTS` | Optional | Story points field |
| `JIRA_FIELD_SPRINT` | Optional | Sprint field |
| `JIRA_FIELD_RISK` | Optional | Risk field |
| `JIRA_FIELD_EPIC_LINK` | Optional | Epic link field |
| `JIRA_EXTRA_FIELDS` | Optional | Extra fields to fetch |

### Azure DevOps

| Variable | Required | Purpose |
|---|---|---|
| `ADO_ORG_URL` | Yes for ADO tool | Azure DevOps org URL |
| `ADO_PROJECT` | Yes for ADO tool | Default project |
| `ADO_PAT` | Yes for ADO tool | Read-only PAT |

### GitHub

| Variable | Required | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | Yes for GitHub tool | Fine-grained read token |

### Teams

| Variable | Required | Purpose |
|---|---|---|
| `TEAMS_WEBHOOK_URL` | Optional | Fallback Teams webhook |
| `TEAMS_WEBHOOK_URL_DEV` | Recommended | DEV channel webhook |
| `TEAMS_WEBHOOK_URL_UAT` | Recommended | UAT channel webhook |
| `TEAMS_WEBHOOK_URL_PROD` | Recommended | PROD channel webhook |
| `SYSTEM_REGISTRY_JSON` | Optional | Multi-system registry for DEV/UAT/PROD routing and per-system defaults |

## Multi-system support

The server now supports multiple systems while staying strictly focused on `DEV`, `UAT`, and `PROD`.

Use `SYSTEM_REGISTRY_JSON` when you have:

- several repositories
- several Azure DevOps release definitions
- several GitHub repos or branches
- different Teams channels per system

Example:

```json
[
  {
    "key": "payments",
    "displayName": "Payments",
    "ado": {
      "project": "Payments",
      "releaseDefinitionId": 12,
      "environments": ["DEV", "UAT", "PROD"]
    },
    "github": {
      "owner": "jbhifi",
      "repo": "payments-service",
      "branch": "main"
    },
    "jira": {
      "epicKey": "PAY-500",
      "title": "Payments Release",
      "releaseIssueJqlTemplate": "project = PAY AND issuetype in (Task, Story, Bug) AND text ~ \"{{buildNumber}}\""
    },
    "teams": {
      "devWebhookUrl": "https://...",
      "uatWebhookUrl": "https://...",
      "prodWebhookUrl": "https://..."
    }
  },
  {
    "key": "orders",
    "displayName": "Orders",
    "ado": {
      "project": "Orders",
      "releaseDefinitionId": 34,
      "environments": ["DEV", "UAT", "PROD"]
    },
    "github": {
      "owner": "jbhifi",
      "repo": "orders-service",
      "branch": "main"
    },
    "jira": {
      "jql": "project = ORD AND fixVersion = '2026.05'",
      "title": "Orders Release"
    },
    "teams": {
      "devWebhookUrl": "https://...",
      "uatWebhookUrl": "https://...",
      "prodWebhookUrl": "https://..."
    }
  }
]
```

Notes:

- `systemKey` can now be passed to posting tools.
- When `systemKey` is provided, the tool can use the configured repo, pipeline, Jira scope, and DEV/UAT/PROD Teams routing for that system.
- Global webhook values still work as fallback.

## Credentials you need from internal systems

### Jira

Collect:

- base URL
- service account email
- API token

Recommended permissions:

- Browse Projects
- View Issues
- View Comments

### Azure DevOps

Collect:

- org URL
- project name
- PAT

Recommended PAT scopes:

- Work Items: Read
- Build: Read
- Release: Read

### GitHub

Collect:

- fine-grained token

Recommended repo permissions:

- Actions: Read
- Contents: Read
- Metadata: Read

### Teams

Collect:

- one Incoming Webhook URL per environment channel you want to target

Typical mapping:

- `TEAMS_WEBHOOK_URL_DEV` → DEV deployment/merge channel
- `TEAMS_WEBHOOK_URL_UAT` → UAT deployment/merge channel
- `TEAMS_WEBHOOK_URL_PROD` → PROD deployment/merge channel
- `TEAMS_WEBHOOK_URL` → fallback or release summary channel

## Allowed hosts example

```env
ALLOWED_HOSTS=your-domain.atlassian.net,dev.azure.com,api.github.com,outlook.office.com,teams.microsoft.com
```

Use the actual hostnames from your Jira, Azure DevOps, GitHub, and Teams webhook URLs.

## Tool reference

### `health_check`

Returns service status and safe runtime flags.

Inputs: none

### `plan_release_from_jira`

Analyzes a Jira epic or JQL scope and returns a readiness summary.

Inputs:

- `epicKey` or `jql`
- `title` optional
- `limit` optional
- `doneStatuses` optional
- `blockedStatuses` optional
- `criticalKeywords` optional

Use this when you want analysis only, without posting.

### `post_ado_deployment_status_to_teams_channel`

Fetches Azure DevOps deployment status and posts one message per environment to Teams.

Inputs:

- `systemKey` optional
- `releaseDefinitionId` optional
- `limit` optional, default `5`
- `environments` optional, defaults to `DEV,UAT,PROD`
- `audience` optional, default `support`
- `title` optional

### `post_prod_release_announcement_to_teams_channel`

Finds a ready release build from ADO (usually from UAT), maps that build to the correct Jira release issue for the system, and posts a production release announcement to Teams.

Inputs:

- `systemKey` optional
- `releaseDefinitionId` optional
- `buildEnvironment` optional, default `UAT`
- `postEnvironment` optional, default `PROD`
- `jiraReleaseJqlTemplate` optional (supports `{{buildNumber}}` and `{{systemKey}}`)
- `title` optional
- `limit` optional, default `10`

Recommended:

- configure `jira.releaseIssueJqlTemplate` on each system in `SYSTEM_REGISTRY_JSON`
- keep `postEnvironment` to `PROD` for release announcements
- keep all routing strictly to `DEV/UAT/PROD`

### `post_github_merge_status_to_teams_channel`

Fetches recent GitHub workflow failures for a branch and posts a merge-status summary to Teams.

Inputs:

- `systemKey` optional
- `owner` optional when supplied by system registry
- `repo` optional when supplied by system registry
- `branch` optional, default `main`
- `environment` optional
- `limit` optional, default `5`
- `title` optional

### `post_jira_release_readiness_to_teams_channel`

Analyzes Jira release scope and posts a readiness summary with recommendation to Teams.

Inputs:

- `systemKey` optional
- `epicKey` or `jql`
- `title` optional
- `environment` optional
- `limit` optional, default `50`

## Example daily workflows

### Azure DevOps deployment update

```text
Post the latest ADO deployment status to Teams for DEV, UAT, and PROD.
```

### GitHub merge update

```text
Post GitHub merge status for org/repo main branch to the DEV Teams channel.
```

### Jira release-readiness update

```text
Analyze epic JB-500 and post the release readiness summary to Teams.
```

## Claude Desktop example

```json
{
  "mcpServers": {
    "jb-release-ops": {
      "command": "node",
      "args": ["/path/to/JB Hi-Fi Projects/dist/index.js"],
      "env": {
        "ALLOWED_HOSTS": "your-domain.atlassian.net,dev.azure.com,api.github.com,teams.microsoft.com,outlook.office.com",
        "ENABLE_WRITE_ACTIONS": "true",
        "ENABLE_PROD_WRITE_ACTIONS": "false",
        "JIRA_BASE_URL": "https://your-domain.atlassian.net",
        "JIRA_EMAIL": "qa-bot@example.com",
        "JIRA_API_TOKEN": "your-jira-token",
        "ADO_ORG_URL": "https://dev.azure.com/your-org",
        "ADO_PROJECT": "YourProject",
        "ADO_PAT": "your-ado-pat",
        "GITHUB_TOKEN": "your-github-token",
        "TEAMS_WEBHOOK_URL_DEV": "https://...",
        "TEAMS_WEBHOOK_URL_UAT": "https://...",
        "TEAMS_WEBHOOK_URL_PROD": "https://...",
        "TEAMS_WEBHOOK_URL": "https://..."
      }
    }
  }
}
```

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev:mcp` | Run locally via `tsx` |
| `npm run build` | Build to `dist/` |
| `npm run typecheck` | TypeScript validation |
| `npm run check` | Typecheck + bu
| `npm run automation:post-ado-deploy` | ADO deployment automation script |
| `npm run automation:post-github-merge-status` | GitHub merge status automation script |
| `npm run automation:post-jira-readiness` | Jira readiness analysis automation script |ild |
| `npm run test:run` | Run all tests once |
| `npm test` | Watch mode |
| `npm start` | Run built server |

## Security model

- host allowlist enforced through `ALLOWED_HOSTS`
- HTTPS required by default
- write actions gated by `ENABLE_WRITE_ACTIONS`
- PROD posting gated separately by `ENABLE_PROD_WRITE_ACTIONS`
- secrets masked in logs and errors
- logs written to stderr only in stdio mode

## Current status

- build passes
- tAutomation workflows

Three GitHub Actions workflows are available for unattended daily automation:

### 1. `main-merge-deployment-update` (main-merge-deployment-update.yml)

Triggers on push to main. Posts Azure DevOps deployment status for DEV/UAT/PROD to Teams.

Required vars:
- `SYSTEM_KEYS` (optional, comma-separated; falls back to single-system mode)

Required secrets:
- `ADO_ORG_URL`, `ADO_PROJECT`, `ADO_PAT`
- `TEAMS_WEBHOOK_URL_DEV`, `TEAMS_WEBHOOK_URL_UAT`, `TEAMS_WEBHOOK_URL_PROD` (or per-system overrides in `SYSTEM_REGISTRY_JSON`)
- `SYSTEM_REGISTRY_JSON` (optional for multi-system)

### 2. `main-merge-github-status-update` (main-merge-github-status-update.yml)

Triggers on push to main. Posts GitHub merge status for main branch to the DEV Teams channel.

Required vars:
- `SYSTEM_KEYS` (optional, comma-separated; falls back to single-system mode)
- `GITHUB_OWNER`, `GITHUB_REPO` (required if not using system registry)

Required secrets:
- `GITHUB_TOKEN` (or `GITHUB_TOKEN_MERGE_STATUS`)
- `TEAMS_WEBHOOK_URL_DEV` (or per-system override)
- `SYSTEM_REGISTRY_JSON` (optional for multi-system)

Optional vars:
- `GITHUB_STATUS_BRANCH` (default: main)
- `TEAMS_GITHUB_STATUS_ENV` (default: DEV)

### 3. `scheduled-jira-readiness-update` (scheduled-jira-readiness-update.yml)

Runs on schedule (by default: 9 AM and 3 PM Monday–Friday). Posts Jira release readiness analysis to the UAT Teams channel.

Required vars:
- `SYSTEM_KEYS` (optional, comma-separated; falls back to single-system mode)
- `JIRA_READINESS_JQL` or `JIRA_READINESS_EPIC_KEY` (required if not using system registry)

Required secrets:
- `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`
- `TEAMS_WEBHOOK_URL_UAT` (or per-system override)
- `SYSTEM_REGISTRY_JSON` (optional for multi-system)

Optional vars:
- `TEAMS_JIRA_READINESS_ENV` (default: UAT)
- `JIRA_READINESS_LIMIT` (default: 50)

All workflows include:
- `ENABLE_DUPLICATE_POST_GUARD=true` (prevents repeated posts within a time window)
- `DUPLICATE_POST_WINDOW_MINUTES=180` (3 hours by default)

Example: To post ADO status for systems `payments` and `orders` every main merge:

```yaml
env:
  SYSTEM_KEYS: payments,orders
```
`post_<source>_<purpose>_to_teams_channel`

This keeps daily automation intent obvious.
