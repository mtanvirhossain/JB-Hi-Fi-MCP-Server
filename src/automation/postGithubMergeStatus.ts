import { fetchFailedGitHubWorkflowRuns } from '../connectors/github.js';
import { postToTeamsWebhook } from '../connectors/teams.js';
import { getSystemConfig } from '../core/config.js';
import { topN } from '../core/formatting.js';
import { logger } from '../core/logger.js';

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

function buildGitHubMergeStatusText(input: {
  owner: string;
  repo: string;
  branch: string;
  failedRuns: Awaited<ReturnType<typeof fetchFailedGitHubWorkflowRuns>>;
  title?: string;
}) {
  const heading = input.title ?? `GitHub Merge Status — ${input.owner}/${input.repo} (${input.branch})`;
  const lines: string[] = [
    `## ${heading}`,
    '',
    `**Branch**: ${input.branch}`,
    `**Failed workflows found**: ${input.failedRuns.length}`,
    '',
  ];

  if (input.failedRuns.length === 0) {
    lines.push('✅ No recent failed merge/workflow runs found.');
  } else {
    lines.push('### Recent failed runs');
    for (const run of topN(input.failedRuns, 5)) {
      const failedJobs = run.failedJobs.map((job) => job.name).join(', ') || 'unknown jobs';
      lines.push(`- **${run.name}** (run ${run.id}) — failed jobs: ${failedJobs}`);
      if (run.url) {
        lines.push(`  Link: ${run.url}`);
      }
    }
  }

  return lines.join('\n').trim();
}

async function postForSystem(systemKey: string, options: { environment: 'DEV' | 'UAT' | 'PROD'; limit: number; title?: string; branchOverride?: string }) {
  const system = getSystemConfig(systemKey);
  if (!system?.github) {
    throw new Error(`System ${systemKey} does not have GitHub configuration.`);
  }

  const owner = system.github.owner;
  const repo = system.github.repo;
  const branch = options.branchOverride ?? system.github.branch ?? 'main';

  const failedRuns = await fetchFailedGitHubWorkflowRuns({
    owner,
    repo,
    branch,
    limit: options.limit,
  });

  const text = buildGitHubMergeStatusText({
    owner,
    repo,
    branch,
    failedRuns,
    title: options.title ?? system.displayName,
  });

  const dedupeKey = [
    'github-merge-status',
    systemKey,
    options.environment,
    branch,
    failedRuns.map((run) => run.id).join(','),
  ].join(':');

  const result = await postToTeamsWebhook({
    text,
    environment: options.environment,
    systemKey,
    dedupeKey,
  });

  logger.info('Posted GitHub merge status', {
    systemKey,
    environment: options.environment,
    status: result.status,
    deduplicated: result.deduplicated,
  });
}

async function postSingleRepo(options: {
  environment: 'DEV' | 'UAT' | 'PROD';
  limit: number;
  owner?: string;
  repo?: string;
  branch?: string;
  title?: string;
}) {
  if (!options.owner || !options.repo) {
    throw new Error('Set SYSTEM_KEYS or provide GITHUB_OWNER and GITHUB_REPO.');
  }

  const branch = options.branch ?? 'main';
  const failedRuns = await fetchFailedGitHubWorkflowRuns({
    owner: options.owner,
    repo: options.repo,
    branch,
    limit: options.limit,
  });

  const text = buildGitHubMergeStatusText({
    owner: options.owner,
    repo: options.repo,
    branch,
    failedRuns,
    title: options.title,
  });

  const dedupeKey = [
    'github-merge-status',
    `${options.owner}/${options.repo}`,
    options.environment,
    branch,
    failedRuns.map((run) => run.id).join(','),
  ].join(':');

  const result = await postToTeamsWebhook({
    text,
    environment: options.environment,
    dedupeKey,
  });

  logger.info('Posted GitHub merge status', {
    owner: options.owner,
    repo: options.repo,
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

  const environment = (process.env.TEAMS_GITHUB_STATUS_ENV ?? 'DEV').trim().toUpperCase();
  if (!['DEV', 'UAT', 'PROD'].includes(environment)) {
    throw new Error('TEAMS_GITHUB_STATUS_ENV must be one of: DEV, UAT, PROD.');
  }

  const limit = parsePositiveInt(process.env.GITHUB_STATUS_LIMIT, 5, 'GITHUB_STATUS_LIMIT');
  const title = process.env.TEAMS_GITHUB_STATUS_TITLE;

  if (systemKeys.length > 0) {
    for (const systemKey of systemKeys) {
      await postForSystem(systemKey, {
        environment: environment as 'DEV' | 'UAT' | 'PROD',
        limit,
        title,
        branchOverride: process.env.GITHUB_STATUS_BRANCH,
      });
    }
    return;
  }

  await postSingleRepo({
    environment: environment as 'DEV' | 'UAT' | 'PROD',
    limit,
    owner: process.env.GITHUB_OWNER,
    repo: process.env.GITHUB_REPO,
    branch: process.env.GITHUB_STATUS_BRANCH,
    title,
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  logger.error('GitHub merge status automation failed', { error: message });
  process.exit(1);
});
