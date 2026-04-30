import { getConfig } from '../core/config.js';
import { extractTicketKeys } from '../core/formatting.js';
import type { GitHubTouchedFile } from '../core/types.js';
import { summarisePaths } from '../core/formatting.js';
import { ensureConfigured, safeJsonFetch } from '../core/security.js';

type GitHubCompareResponse = {
  files?: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    changes: number;
  }>;
  commits?: Array<{ sha: string; commit?: { message?: string } }>;
  ahead_by?: number;
  behind_by?: number;
  total_commits?: number;
};

type GitHubWorkflowRunsResponse = {
  workflow_runs?: Array<{
    id: number;
    name?: string;
    display_title?: string;
    head_branch?: string;
    head_sha?: string;
    status?: string;
    conclusion?: string;
    html_url?: string;
    created_at?: string;
    updated_at?: string;
  }>;
};

type GitHubWorkflowJobsResponse = {
  jobs?: Array<{
    id: number;
    name?: string;
    status?: string;
    conclusion?: string;
    html_url?: string;
    steps?: Array<{
      name?: string;
      status?: string;
      conclusion?: string;
      number?: number;
    }>;
  }>;
};

export async function analyzeGitHubCompare(input: {
  owner: string;
  repo: string;
  base: string;
  head: string;
  maxFiles: number;
}) {
  const config = getConfig();
  const github = ensureConfigured(config.github, 'GitHub is not configured. Set GITHUB_TOKEN.');
  const url = new URL(`/repos/${input.owner}/${input.repo}/compare/${input.base}...${input.head}`, 'https://api.github.com');

  const response = await safeJsonFetch<GitHubCompareResponse>(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${github.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
    'GitHub compare',
    {
      allowedPathPrefixes: config.connectorPolicies.github.allowedPathPrefixes,
      allowedQueryParams: [],
    },
  );

  const files: GitHubTouchedFile[] = (response.files ?? []).slice(0, input.maxFiles).map((file) => ({
    filename: file.filename,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
  }));

  const commitMessages = (response.commits ?? []).map((commit) => commit.commit?.message ?? '').filter(Boolean);
  const referencedTicketKeys = extractTicketKeys(commitMessages);

  return {
    files,
    pathGroups: summarisePaths(files.map((file) => file.filename)),
    totalCommits: response.total_commits ?? response.commits?.length ?? 0,
    aheadBy: response.ahead_by ?? 0,
    behindBy: response.behind_by ?? 0,
    commitMessages,
    referencedTicketKeys,
  };
}

export async function fetchFailedGitHubWorkflowRuns(input: {
  owner: string;
  repo: string;
  branch: string;
  limit: number;
}) {
  const config = getConfig();
  const github = ensureConfigured(config.github, 'GitHub is not configured. Set GITHUB_TOKEN.');

  const runsUrl = new URL(`/repos/${input.owner}/${input.repo}/actions/runs`, 'https://api.github.com');
  runsUrl.searchParams.set('branch', input.branch);
  runsUrl.searchParams.set('status', 'completed');
  runsUrl.searchParams.set('per_page', String(Math.min(input.limit, 20)));

  const runsResponse = await safeJsonFetch<GitHubWorkflowRunsResponse>(
    runsUrl,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${github.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    },
    'GitHub workflow runs fetch',
    {
      allowedPathPrefixes: config.connectorPolicies.github.allowedPathPrefixes,
      allowedQueryParams: ['branch', 'status', 'per_page'],
    },
  );

  const failedRuns = (runsResponse.workflow_runs ?? [])
    .filter((run) => (run.conclusion ?? '').toLowerCase() === 'failure')
    .slice(0, Math.min(input.limit, 20));

  const diagnostics = await Promise.all(
    failedRuns.map(async (run) => {
      const jobsUrl = new URL(`/repos/${input.owner}/${input.repo}/actions/runs/${run.id}/jobs`, 'https://api.github.com');
      jobsUrl.searchParams.set('per_page', '100');

      const jobsResponse = await safeJsonFetch<GitHubWorkflowJobsResponse>(
        jobsUrl,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${github.token}`,
            'X-GitHub-Api-Version': '2022-11-28',
          },
        },
        'GitHub workflow jobs fetch',
        {
          allowedPathPrefixes: config.connectorPolicies.github.allowedPathPrefixes,
          allowedQueryParams: ['per_page'],
        },
      );

      const failedJobs = (jobsResponse.jobs ?? [])
        .filter((job) => (job.conclusion ?? '').toLowerCase() === 'failure')
        .map((job) => ({
          name: job.name ?? 'Unnamed job',
          failedSteps: (job.steps ?? [])
            .filter((step) => (step.conclusion ?? '').toLowerCase() === 'failure')
            .map((step) => step.name ?? `Step ${step.number ?? '?'}`)
            .filter(Boolean),
          url: job.html_url,
        }));

      return {
        id: run.id,
        name: run.name ?? run.display_title ?? 'GitHub Actions workflow',
        branch: run.head_branch ?? input.branch,
        sha: run.head_sha,
        url: run.html_url,
        createdAt: run.created_at,
        updatedAt: run.updated_at,
        failedJobs,
      };
    }),
  );

  return diagnostics;
}
