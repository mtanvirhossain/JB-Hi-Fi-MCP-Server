import { buildEpicJql, searchJiraIssues } from '../connectors/jira.js';
import { postToTeamsWebhook } from '../connectors/teams.js';
import { getSystemConfig } from '../core/config.js';
import { topN } from '../core/formatting.js';
import { logger } from '../core/logger.js';
import { createReleaseSummary } from '../tools/release.js';

function parsePositiveInt(value: string | undefined, fallback: number, label: string) {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }

  return parsed;
}

function buildReadinessText(input: {
  title: string;
  summary: ReturnType<typeof createReleaseSummary>;
  items: Awaited<ReturnType<typeof searchJiraIssues>>;
}) {
  const readinessLines = [
    `## Release Readiness Analysis: ${input.title}`,
    '',
    `**Overall Score**: ${input.summary.readinessScore}% - ${input.summary.goNoGo.toUpperCase()}`,
    '',
    '### Status Breakdown',
    `- **Done**: ${input.summary.done}/${input.summary.total} items`,
    `- **In Progress**: ${input.summary.inProgress} items`,
    `- **Blocked**: ${input.summary.blocked} items`,
    `- **Testing Ready**: ${input.summary.testingReady}/${input.summary.total} items verified`,
    '',
    '### Key Items',
    ...topN(input.items, 5).map((item) => `- **${item.key}**: ${item.title} [${item.status}]`),
    '',
  ];

  if (input.summary.blockedItems.length > 0) {
    readinessLines.push(
      '### ⚠️ Blocked Items (Action Required)',
      ...topN(input.summary.blockedItems, 4).map((item) => `- **${item.key}**: ${item.title}`),
      '',
    );
  }

  if (input.summary.criticalItems.length > 0) {
    readinessLines.push(
      '### 🔴 Critical Items (Monitor Closely)',
      ...topN(input.summary.criticalItems, 3).map((item) => `- **${item.key}**: ${item.title}`),
      '',
    );
  }

  readinessLines.push(
    '### Recommendation',
    input.summary.goNoGo === 'go'
      ? '✅ **GO** — Release is ready to proceed. All critical items resolved and testing coverage sufficient.'
      : input.summary.goNoGo === 'conditional'
        ? '🟡 **CONDITIONAL GO** — May proceed with accepted risks. Review blocked items below before go-live.'
        : '🛑 **NO GO** — Release is not ready. Resolve critical blockers and increase testing coverage before proceeding.',
    '',
    '**Next Actions**',
    ...input.summary.nextActions.slice(0, 3).map((action) => `- ${action}`),
  );

  return readinessLines.join('\n').trim();
}

async function postForSystem(systemKey: string, options: {
  environment: 'DEV' | 'UAT' | 'PROD';
  limit: number;
  title?: string;
  jqlOverride?: string;
  epicOverride?: string;
}) {
  const system = getSystemConfig(systemKey);
  if (!system?.jira) {
    throw new Error(`System ${systemKey} does not have Jira scope configuration.`);
  }

  const resolvedEpicKey = options.epicOverride ?? system.jira.epicKey;
  const query = options.jqlOverride ?? system.jira.jql ?? (resolvedEpicKey ? buildEpicJql(resolvedEpicKey) : undefined);
  if (!query) {
    throw new Error(`System ${systemKey} is missing Jira query scope (jql or epicKey).`);
  }

  const items = await searchJiraIssues({ jql: query, limit: options.limit });
  const summary = createReleaseSummary('jira', options.title ?? system.jira.title ?? system.displayName ?? 'Release readiness analysis', items);

  const text = buildReadinessText({
    title: options.title ?? system.jira.title ?? resolvedEpicKey ?? system.displayName ?? 'Scope',
    summary,
    items,
  });

  const dedupeKey = [
    'jira-readiness',
    systemKey,
    options.environment,
    summary.goNoGo,
    String(summary.readinessScore),
    summary.blockedItems.slice(0, 5).map((item) => item.key).join(','),
    summary.criticalItems.slice(0, 5).map((item) => item.key).join(','),
  ].join(':');

  const result = await postToTeamsWebhook({
    text,
    environment: options.environment,
    systemKey,
    dedupeKey,
  });

  logger.info('Posted Jira release readiness', {
    systemKey,
    environment: options.environment,
    status: result.status,
    deduplicated: result.deduplicated,
  });
}

async function postSingleScope(options: {
  environment: 'DEV' | 'UAT' | 'PROD';
  limit: number;
  title?: string;
  jql?: string;
  epicKey?: string;
}) {
  const query = options.jql ?? (options.epicKey ? buildEpicJql(options.epicKey) : undefined);
  if (!query) {
    throw new Error('Set SYSTEM_KEYS or provide JIRA_READINESS_JQL or JIRA_READINESS_EPIC_KEY.');
  }

  const items = await searchJiraIssues({ jql: query, limit: options.limit });
  const summary = createReleaseSummary('jira', options.title ?? options.epicKey ?? 'Release readiness analysis', items);
  const text = buildReadinessText({
    title: options.title ?? options.epicKey ?? 'Scope',
    summary,
    items,
  });

  const dedupeKey = [
    'jira-readiness',
    options.environment,
    summary.goNoGo,
    String(summary.readinessScore),
    summary.blockedItems.slice(0, 5).map((item) => item.key).join(','),
    summary.criticalItems.slice(0, 5).map((item) => item.key).join(','),
  ].join(':');

  const result = await postToTeamsWebhook({
    text,
    environment: options.environment,
    dedupeKey,
  });

  logger.info('Posted Jira release readiness', {
    environment: options.environment,
    status: result.status,
    deduplicated: result.deduplicated,
  });
}

async function main() {
  const systemKeys = (process.env.SYSTEM_KEYS ?? process.env.SYSTEM_KEY ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const environment = (process.env.TEAMS_JIRA_READINESS_ENV ?? 'UAT').trim().toUpperCase();
  if (!['DEV', 'UAT', 'PROD'].includes(environment)) {
    throw new Error('TEAMS_JIRA_READINESS_ENV must be one of: DEV, UAT, PROD.');
  }

  const limit = parsePositiveInt(process.env.JIRA_READINESS_LIMIT, 50, 'JIRA_READINESS_LIMIT');
  const title = process.env.TEAMS_JIRA_READINESS_TITLE;

  if (systemKeys.length > 0) {
    for (const systemKey of systemKeys) {
      await postForSystem(systemKey, {
        environment: environment as 'DEV' | 'UAT' | 'PROD',
        limit,
        title,
        jqlOverride: process.env.JIRA_READINESS_JQL,
        epicOverride: process.env.JIRA_READINESS_EPIC_KEY,
      });
    }
    return;
  }

  await postSingleScope({
    environment: environment as 'DEV' | 'UAT' | 'PROD',
    limit,
    title,
    jql: process.env.JIRA_READINESS_JQL,
    epicKey: process.env.JIRA_READINESS_EPIC_KEY,
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  logger.error('Jira release readiness automation failed', { error: message });
  process.exit(1);
});
