// MCP server type used to attach operational tools to the shared server instance.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// Zod schemas validate incoming tool parameters before execution.
import * as z from 'zod/v4';

// Jira issue reader for fetching epic scope and testing status from comments.
import { searchJiraIssues, buildEpicJql } from '../connectors/jira.js';
// System registry lookup for multi-system defaults and routing.
import { getSystemConfig } from '../core/config.js';
// Azure DevOps deployment status reader.
import { fetchAdoDeploymentEnvironmentUpdates, fetchAdoReleaseStatus } from '../connectors/azureDevopsRelease.js';
// GitHub workflow status reader for merge pipeline checks.
import { fetchFailedGitHubWorkflowRuns } from '../connectors/github.js';
// Teams posting helpers for single-channel and per-environment notifications.
import { postToEnvironmentTeamsChannels, postToTeamsWebhook } from '../connectors/teams.js';
// Builders that turn raw ADO deployment data into readable summaries and posts.
import { buildAdoDeploymentSummaryText, buildAdoEnvironmentTeamsPost } from '../tools/adoDeploymentUpdates.js';
// Release summary builder for analyzing release readiness from Jira tickets.
import { createReleaseSummary } from '../tools/release.js';
// Formatting utility for selecting top items.
import { topN } from '../core/formatting.js';

export function registerOperationsTools(server: McpServer) {
  function extractBuildNumberFromReleaseName(value: string) {
    const exactDateBuild = value.match(/\b\d{8}\.\d+\b/);
    if (exactDateBuild) {
      return exactDateBuild[0];
    }

    const genericBuild = value.match(/\b\d+\.\d+\b/);
    if (genericBuild) {
      return genericBuild[0];
    }

    return value;
  }

  function normalizeStatus(value: string | undefined) {
    return (value ?? '').trim().toLowerCase();
  }

  function applyTemplate(template: string, values: Record<string, string>) {
    return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{{${key}}}`, value), template);
  }

  server.registerTool(
    'post_prod_release_announcement_to_teams_channel',
    {
      title: 'Post PROD release announcement to Teams',
      description:
        'Finds latest ready UAT release from Azure DevOps, maps build number to the correct Jira release issue for a system, and posts release announcement to Teams with both links.',
      inputSchema: {
        systemKey: z.string().optional().describe('Optional system key from SYSTEM_REGISTRY_JSON.'),
        releaseDefinitionId: z.number().optional().describe('Optional release definition override.'),
        buildEnvironment: z.enum(['DEV', 'UAT', 'PROD']).default('UAT').describe('Environment used to select the ready build.'),
        postEnvironment: z.enum(['DEV', 'UAT', 'PROD']).default('PROD').describe('Teams environment channel to post the release announcement.'),
        jiraReleaseJqlTemplate: z
          .string()
          .optional()
          .describe('Optional JQL template. Supports {{buildNumber}} and {{systemKey}} placeholders.'),
        title: z.string().optional().describe('Optional custom announcement title.'),
        limit: z.number().int().min(1).max(20).default(10),
      },
    },
    async ({ systemKey, releaseDefinitionId, buildEnvironment, postEnvironment, jiraReleaseJqlTemplate, title, limit }) => {
      const system = getSystemConfig(systemKey);
      if (systemKey && !system) {
        throw new Error(`Unknown system key: ${systemKey}`);
      }

      const releases = await fetchAdoReleaseStatus({
        releaseDefinitionId: releaseDefinitionId ?? system?.ado?.releaseDefinitionId,
        limit,
        orgUrl: system?.ado?.orgUrl,
        project: system?.ado?.project,
        pat: system?.ado?.pat,
      });

      const preferredStatuses = new Set(['succeeded', 'partiallysucceeded']);

      const releaseWithPreferredEnv = releases.find((release) =>
        release.environments.some(
          (environment) =>
            environment.name?.trim().toUpperCase() === buildEnvironment
            && preferredStatuses.has(normalizeStatus(environment.status)),
        ),
      );

      const releaseWithAnyEnvMatch = releases.find((release) =>
        release.environments.some((environment) => environment.name?.trim().toUpperCase() === buildEnvironment),
      );

      const selectedRelease = releaseWithPreferredEnv ?? releaseWithAnyEnvMatch;
      if (!selectedRelease) {
        throw new Error(`No release found with environment ${buildEnvironment}.`);
      }

      const buildNumber = extractBuildNumberFromReleaseName(selectedRelease.name);

      const template = jiraReleaseJqlTemplate ?? system?.jira?.releaseIssueJqlTemplate;
      const resolvedJql = template
        ? applyTemplate(template, {
            buildNumber,
            systemKey: systemKey ?? '',
          })
        : systemKey
          ? `text ~ "\\"${buildNumber}\\"" AND text ~ "\\"${systemKey}\\""`
          : undefined;

      if (!resolvedJql) {
        throw new Error('Provide jiraReleaseJqlTemplate or systemKey with jira.releaseIssueJqlTemplate configured in SYSTEM_REGISTRY_JSON.');
      }

      const jiraCandidates = await searchJiraIssues({ jql: resolvedJql, limit: 20 });
      if (jiraCandidates.length === 0) {
        throw new Error(`No Jira release issue found for build ${buildNumber}.`);
      }

      const jiraIssue = jiraCandidates.find((issue) => issue.title.includes(buildNumber)) ?? jiraCandidates[0];

      const fallbackAdoUrl = system?.ado?.orgUrl && system?.ado?.project
        ? `${system.ado.orgUrl.replace(/\/$/, '')}/${encodeURIComponent(system.ado.project)}/_releaseProgress?releaseId=${selectedRelease.id}`
        : undefined;

      const releaseUrl = selectedRelease.webUrl ?? fallbackAdoUrl;
      const heading = title ?? `Production Deployment - ${system?.displayName ?? systemKey ?? selectedRelease.definition ?? 'Release'}`;

      const lines = [
        `## ${heading}`,
        '',
        `Hi team, this release is ready for production deployment from **${buildEnvironment}**.`,
        '',
        releaseUrl
          ? `Build ${buildNumber}: ${releaseUrl}`
          : `Build ${buildNumber}`,
        jiraIssue.url
          ? `Release issue ${jiraIssue.key}: ${jiraIssue.url}`
          : `Release issue ${jiraIssue.key}`,
      ];

      const text = lines.join('\n');
      const result = await postToTeamsWebhook({
        text,
        environment: postEnvironment,
        systemKey,
      });

      return {
        content: [
          {
            type: 'text',
            text: `Release announcement posted to Teams (${postEnvironment}): HTTP ${result.status}\n\n---\n${text}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'post_ado_deployment_status_to_teams_channel',
    {
      title: 'Post ADO deployment status to Teams channel',
      description:
        'Fetches Azure DevOps deployment status for DEV/UAT/PROD and posts environment-specific updates to dedicated Teams channels.',
      inputSchema: {
        systemKey: z.string().optional().describe('Optional configured system key from SYSTEM_REGISTRY_JSON.'),
        releaseDefinitionId: z.number().optional(),
        limit: z.number().int().min(1).max(20).default(5),
        environments: z.array(z.string()).optional().describe('Optional environment names. Defaults to DEV, UAT, PROD.'),
        audience: z.enum(['business', 'support', 'engineering']).default('support'),
        title: z.string().optional(),
      },
    },
    async ({ systemKey, releaseDefinitionId, limit, environments, audience, title }) => {
      const system = getSystemConfig(systemKey);
      if (systemKey && !system) {
        throw new Error(`Unknown system key: ${systemKey}`);
      }
      const targetEnvironments = environments ?? system?.ado?.environments ?? ['DEV', 'UAT', 'PROD'];
      const updates = await fetchAdoDeploymentEnvironmentUpdates({
        releaseDefinitionId: releaseDefinitionId ?? system?.ado?.releaseDefinitionId,
        limit,
        environments: targetEnvironments,
        orgUrl: system?.ado?.orgUrl,
        project: system?.ado?.project,
        pat: system?.ado?.pat,
      });

      const posts = targetEnvironments.map((environment) => ({
        environment,
        systemKey,
        text: buildAdoEnvironmentTeamsPost({
          updates,
          environment,
          audience,
          title: title ?? system?.displayName,
        }),
      }));

      const posted = await postToEnvironmentTeamsChannels({ posts });

      const summary = buildAdoDeploymentSummaryText(updates);
      const postedText = posted.map((item) => `- ${item.environment}: HTTP ${item.status}`).join('\n');
      return {
        content: [
          {
            type: 'text',
            text: `${summary}\n\n---\nTeams posts sent to environment channels:\n${postedText}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'post_github_merge_status_to_teams_channel',
    {
      title: 'Post GitHub merge status to Teams channel',
      description:
        'Fetches recent GitHub workflow merge status for a branch and posts status summary to the selected Teams environment channel.',
      inputSchema: {
        systemKey: z.string().optional().describe('Optional configured system key from SYSTEM_REGISTRY_JSON.'),
        owner: z.string().optional().describe('GitHub org or user. Optional when provided by the selected system key.'),
        repo: z.string().optional().describe('GitHub repository name. Optional when provided by the selected system key.'),
        branch: z.string().optional().default('main').describe('Branch to inspect merge/workflow status for.'),
        environment: z
          .enum(['DEV', 'UAT', 'PROD'])
          .optional()
          .describe('Target environment Teams channel. Falls back to TEAMS_WEBHOOK_URL if not specified.'),
        limit: z.number().int().min(1).max(20).default(5),
        title: z.string().optional().describe('Optional custom title for the status post.'),
      },
    },
    async ({ systemKey, owner, repo, branch, environment, limit, title }) => {
      const system = getSystemConfig(systemKey);
      if (systemKey && !system) {
        throw new Error(`Unknown system key: ${systemKey}`);
      }
      const resolvedOwner = owner || system?.github?.owner;
      const resolvedRepo = repo || system?.github?.repo;
      const resolvedBranch = branch || system?.github?.branch || 'main';

      if (!resolvedOwner || !resolvedRepo) {
        throw new Error('Provide owner and repo, or configure them on the selected system key.');
      }

      const failedRuns = await fetchFailedGitHubWorkflowRuns({
        owner: resolvedOwner,
        repo: resolvedRepo,
        branch: resolvedBranch,
        limit,
      });

      const heading = title ?? `GitHub Merge Status — ${resolvedOwner}/${resolvedRepo} (${resolvedBranch})`;
      const lines: string[] = [
        `## ${heading}`,
        '',
        `**Branch**: ${resolvedBranch}`,
        `**Failed workflows found**: ${failedRuns.length}`,
        '',
      ];

      if (failedRuns.length === 0) {
        lines.push('✅ No recent failed merge/workflow runs found.');
      } else {
        lines.push('### Recent failed runs');
        for (const run of topN(failedRuns, 5)) {
          const failedJobs = run.failedJobs.map((job) => job.name).join(', ') || 'unknown jobs';
          lines.push(`- **${run.name}** (run ${run.id}) — failed jobs: ${failedJobs}`);
          if (run.url) {
            lines.push(`  Link: ${run.url}`);
          }
        }
      }

      const text = lines.join('\n').trim();
  const result = await postToTeamsWebhook({ text, environment, systemKey });
      const channelLabel = environment ?? 'default';

      return {
        content: [
          {
            type: 'text',
            text: `GitHub merge status posted to Teams channel (${channelLabel}): HTTP ${result.status}\n\n---\n${text}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    'post_jira_release_readiness_to_teams_channel',
    {
      title: 'Post Jira release readiness to Teams channel',
      description:
        'Analyzes Jira epic/scope for testing status and readiness notes from issue comments, then posts release readiness summary to Teams.',
      inputSchema: {
        systemKey: z.string().optional().describe('Optional configured system key from SYSTEM_REGISTRY_JSON.'),
        epicKey: z.string().optional().describe('Jira epic key (e.g., JB-500)'),
        jql: z.string().optional().describe('Jira JQL query for release scope'),
        title: z.string().optional().describe('Release name or title'),
        environment: z
          .enum(['DEV', 'UAT', 'PROD'])
          .optional()
          .describe('Target Teams channel (DEV/UAT/PROD). Falls back to TEAMS_WEBHOOK_URL if not specified.'),
        limit: z.number().int().min(1).max(100).default(50).describe('Max items to analyze'),
      },
    },
    async ({ systemKey, epicKey, jql, title, environment, limit }) => {
        const system = getSystemConfig(systemKey);
        if (systemKey && !system) {
          throw new Error(`Unknown system key: ${systemKey}`);
        }
        // Build JQL query from epic or use provided query
        const resolvedEpicKey = epicKey ?? system?.jira?.epicKey;
        const query = jql ?? system?.jira?.jql ?? (resolvedEpicKey ? buildEpicJql(resolvedEpicKey) : undefined);
        if (!query) {
          throw new Error('Provide either epicKey or jql, or configure jira scope for the selected system key.');
        }

        // Fetch Jira issues with comments for testing notes
        const items = await searchJiraIssues({ jql: query, limit });
      
        // Analyze readiness from issue statuses, testing coverage, and comments
        const summary = createReleaseSummary('jira', title ?? 'Release readiness analysis', items);
      
        // Build readiness analysis post formatted for Teams
        const readinessLines = [
          `## Release Readiness Analysis: ${title ?? system?.jira?.title ?? resolvedEpicKey ?? system?.displayName ?? 'Scope'}`,
          '',
          `**Overall Score**: ${summary.readinessScore}% - ${summary.goNoGo.toUpperCase()}`,
          `**Analysis Time**: ${new Date().toISOString()}`,
          summary.estimatedReadyDate ? `**Estimated Ready**: ${summary.estimatedReadyDate}` : '',
          '',
          '### Status Breakdown',
          `- **Done**: ${summary.done}/${summary.total} items`,
          `- **In Progress**: ${summary.inProgress} items`,
          `- **Blocked**: ${summary.blocked} items`,
          `- **Testing Ready**: ${summary.testingReady}/${summary.total} items verified`,
          '',
          '### 📊 Score Explanation',
          summary.scoreExplanation,
          '',
          '### 🧪 Testing Status',
          `- **Pending Testing**: ${summary.pendingTestingItems.length} tickets (awaiting QA/UAT)`,
          `- **In Testing**: ${summary.inTestingItems.length} tickets (actively being tested)`,
          `- **Testing Complete**: ${summary.testingReady} tickets (evidence collected)`,
          '',
        ].filter(line => line !== '');

        // Add conflict detection alerts
        if (summary.conflictedItems.length > 0) {
          readinessLines.push(
            '### ⚠️ Status Conflicts Detected',
            `${summary.conflictedItems.length} ${summary.conflictedItems.length === 1 ? 'item' : 'items'} with conflicting ticket status vs. test evidence:`,
            ...topN(summary.conflictedItems, 3).map((item) =>
              `- **${item.key}**: Status says "${item.testStatusConflict?.statusSays}" but evidence shows "${item.testStatusConflict?.evidenceSays}"`
            ),
            '',
          );
        }

        // Add high-impact dependencies alert
        if (summary.highImpactItems.length > 0) {
          readinessLines.push(
            '### 🔗 High-Impact Dependencies',
            `${summary.highImpactItems.length} critical ${summary.highImpactItems.length === 1 ? 'item' : 'items'} block other features:`,
            ...topN(summary.highImpactItems, 3).map((item) =>
              `- **${item.key}**: Blocks ${item.dependencyImpact?.blocksCount} other ${item.dependencyImpact?.blocksCount === 1 ? 'item' : 'items'}`
            ),
            '',
          );
        }

        // Add CRITICAL pending testing alert (red)
        if (summary.criticalPendingTesting.length > 0) {
          readinessLines.push(
            '### 🚨 CRITICAL - Pending Testing (URGENT)',
            `${summary.criticalPendingTesting.length} critical ${summary.criticalPendingTesting.length === 1 ? 'item' : 'items'} awaiting testing:`,
            ...topN(summary.criticalPendingTesting, 5).map((item) => `- **${item.key}**: ${item.title}`),
            '',
          );
        }

        // Add CRITICAL in testing alert (yellow)
        if (summary.criticalInTesting.length > 0) {
          readinessLines.push(
            '### ⏳ CRITICAL - In Testing (Monitor)',
            `${summary.criticalInTesting.length} critical ${summary.criticalInTesting.length === 1 ? 'item' : 'items'} currently being tested:`,
            ...topN(summary.criticalInTesting, 5).map((item) => `- **${item.key}**: ${item.title}`),
            '',
          );
        }

        // Add overall pending testing list
        if (summary.pendingTestingItems.length > 0 && summary.pendingTestingItems.length <= 15) {
          readinessLines.push(
            '### Tickets Awaiting QA/UAT',
            ...topN(summary.pendingTestingItems, 10).map((item) => `- **${item.key}**: ${item.title} [${item.status}]`),
            '',
          );
        }

        // Add overall in testing list
        if (summary.inTestingItems.length > 0 && summary.inTestingItems.length <= 15) {
          readinessLines.push(
            '### Tickets Currently in Testing',
            ...topN(summary.inTestingItems, 10).map((item) => `- **${item.key}**: ${item.title} [${item.status}]`),
            '',
          );
        }

        // Add summary counts if many pending/in testing
        if (summary.pendingTestingItems.length > 15) {
          readinessLines.push(
            `📋 **${summary.pendingTestingItems.length} tickets total awaiting testing** (showing top 10 above)`,
            '',
          );
        }
        if (summary.inTestingItems.length > 15) {
          readinessLines.push(
            `🔄 **${summary.inTestingItems.length} tickets total in testing** (showing top 10 above)`,
            '',
          );
        }

        // Add key items snapshot
        readinessLines.push(
          '### Key Items Snapshot',
          ...topN(items, 5).map((item) => `- **${item.key}**: ${item.title} [${item.status}]`),
          '',
        );

        // Add blocked items alert if any
        if (summary.blockedItems.length > 0) {
          readinessLines.push(
            '### ⚠️ Blocked Items (Action Required)',
            ...topN(summary.blockedItems, 4).map((item) => `- **${item.key}**: ${item.title}`),
            '',
          );
        }

        // Add critical items if any (non-testing specific)
        if (summary.criticalItems.length > 0 && summary.criticalPendingTesting.length === 0 && summary.criticalInTesting.length === 0) {
          readinessLines.push(
            '### 🔴 Critical Items (Monitor Closely)',
            ...topN(summary.criticalItems, 3).map((item) => `- **${item.key}**: ${item.title}`),
            '',
          );
        }

        // Add recommendation
        readinessLines.push(
          '### Recommendation',
          summary.goNoGo === 'go'
            ? '✅ **GO** — Release is ready to proceed. All critical items resolved and testing coverage sufficient.'
            : summary.goNoGo === 'conditional'
              ? '🟡 **CONDITIONAL GO** — May proceed with accepted risks. Review blocked items below before go-live.'
              : '🛑 **NO GO** — Release is not ready. Resolve critical blockers and increase testing coverage before proceeding.',
          '',
          '**Next Actions**',
          ...summary.nextActions.slice(0, 3).map((action) => `- ${action}`),
        );

        const text = readinessLines.join('\n').trim();
      
        // Post to Teams release channel
        const result = await postToTeamsWebhook({ text, environment, systemKey });
        const channelLabel = environment ?? 'default';

        return {
          content: [
            {
              type: 'text',
              text: `Jira release readiness posted to Teams channel (${channelLabel}): HTTP ${result.status}\n\n---\n${text}`,
            },
          ],
        };
    },
  );
}
