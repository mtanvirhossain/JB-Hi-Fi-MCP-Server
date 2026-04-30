import { getConfig } from '../core/config.js';
import { ensureConfigured, ensureScopedQuery, patAuthHeader, safeJsonFetch } from '../core/security.js';

function resolveAdoConnection(input?: { orgUrl?: string; project?: string; pat?: string }) {
  const config = getConfig();
  const base = ensureConfigured(config.azureDevOps, 'Azure DevOps is not configured.');

  const resolved = {
    orgUrl: input?.orgUrl ?? base.orgUrl,
    project: input?.project ?? base.project,
    pat: input?.pat ?? base.pat,
  };

  if (!resolved.orgUrl || !resolved.project || !resolved.pat) {
    throw new Error('Azure DevOps connection is incomplete. Provide orgUrl, project, and pat or configure default ADO settings.');
  }

  return resolved;
}

type AdoBuildResponse = {
  value: Array<{
    id: number;
    buildNumber: string;
    status: string;
    result?: string;
    startTime?: string;
    finishTime?: string;
    definition?: { name?: string };
    sourceVersion?: string;
    requestedFor?: { displayName?: string };
  }>;
};

type AdoReleaseResponse = {
  value: Array<{
    id: number;
    name: string;
    status: string;
    createdOn?: string;
    modifiedOn?: string;
    createdBy?: { displayName?: string };
    releaseDefinition?: { name?: string };
    _links?: { web?: { href?: string } };
    environments?: Array<{
      name?: string;
      status?: string;
      deploymentAttempts?: number;
    }>;
  }>;
};

type AdoIssueResponse = {
  value: Array<{
    id: number;
    fields: Record<string, unknown>;
    url?: string;
  }>;
};

type AdoBuildTimelineResponse = {
  records?: Array<{
    id?: string;
    parentId?: string;
    type?: string;
    name?: string;
    result?: string;
    state?: string;
    issues?: Array<{
      type?: string;
      message?: string;
    }>;
  }>;
};

export async function fetchAdoBuildPipelineStatus(input: { definitionId?: number; branchName?: string; limit: number; orgUrl?: string; project?: string; pat?: string }) {
  const config = getConfig();
  const ado = resolveAdoConnection(input);
  const baseUrl = new URL(ado.orgUrl);

  const url = new URL(
    `/${ado.project}/_apis/build/builds?definitions=${input.definitionId ?? ''}&branchName=${input.branchName ?? 'main'}&$top=${input.limit}&api-version=7.1`,
    baseUrl,
  );

  const response = await safeJsonFetch<AdoBuildResponse>(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: patAuthHeader(ado.pat),
      },
    },
    'Azure DevOps build status fetch',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['definitions', 'branchName', '$top', 'api-version'],
    },
  );

  return response.value
    .slice(0, Math.min(input.limit, 20))
    .map((build) => ({
      id: build.id,
      buildNumber: build.buildNumber,
      status: build.status,
      result: build.result,
      definition: build.definition?.name ?? 'Unknown',
      startTime: build.startTime,
      finishTime: build.finishTime,
      requestedBy: build.requestedFor?.displayName,
      sourceVersion: build.sourceVersion,
    }));
}

export async function fetchAdoFailedBuildDiagnostics(input: { definitionId?: number; branchName?: string; limit: number; orgUrl?: string; project?: string; pat?: string }) {
  const builds = await fetchAdoBuildPipelineStatus({
    definitionId: input.definitionId,
    branchName: input.branchName,
    limit: Math.min(input.limit, 20),
    orgUrl: input.orgUrl,
    project: input.project,
    pat: input.pat,
  });

  const config = getConfig();
  const ado = resolveAdoConnection(input);
  const baseUrl = new URL(ado.orgUrl);

  const failedBuilds = builds.filter((build) => (build.result ?? '').toLowerCase() !== 'succeeded');

  const diagnostics = await Promise.all(
    failedBuilds.map(async (build) => {
      const timelineUrl = new URL(`/${ado.project}/_apis/build/builds/${build.id}/timeline?api-version=7.1`, baseUrl);
      const timeline = await safeJsonFetch<AdoBuildTimelineResponse>(
        timelineUrl,
        {
          method: 'GET',
          headers: {
            Authorization: patAuthHeader(ado.pat),
          },
        },
        'Azure DevOps build timeline fetch',
        {
          allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
          allowedQueryParams: ['api-version'],
        },
      );

      const issueMessages = (timeline.records ?? [])
        .flatMap((record) => record.issues ?? [])
        .map((issue) => issue.message ?? '')
        .filter(Boolean)
        .slice(0, 20);

      const failedSteps = (timeline.records ?? [])
        .filter((record) => (record.result ?? '').toLowerCase() === 'failed')
        .map((record) => record.name ?? record.type ?? 'Unknown step')
        .filter(Boolean)
        .slice(0, 20);

      return {
        ...build,
        issueMessages,
        failedSteps,
      };
    }),
  );

  return diagnostics;
}

export async function fetchAdoReleaseStatus(input: { releaseDefinitionId?: number; limit: number; orgUrl?: string; project?: string; pat?: string }) {
  const config = getConfig();
  const ado = resolveAdoConnection(input);
  const baseUrl = new URL(ado.orgUrl);

  const url = new URL(
    `/${ado.project}/_apis/release/releases?definitionId=${input.releaseDefinitionId ?? ''}&$top=${input.limit}&api-version=7.1`,
    baseUrl,
  );

  const response = await safeJsonFetch<AdoReleaseResponse>(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: patAuthHeader(ado.pat),
      },
    },
    'Azure DevOps release status fetch',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['definitionId', '$top', 'api-version'],
    },
  );

  return response.value
    .slice(0, Math.min(input.limit, 20))
    .map((release) => ({
      id: release.id,
      name: release.name,
      status: release.status,
      definition: release.releaseDefinition?.name,
      webUrl: release._links?.web?.href,
      createdOn: release.createdOn,
      modifiedOn: release.modifiedOn,
      createdBy: release.createdBy?.displayName,
      environments: (release.environments ?? []).map((env) => ({
        name: env.name,
        status: env.status,
        deploymentAttempts: env.deploymentAttempts ?? 0,
      })),
    }));
}

function normalizeEnvironmentName(value: string) {
  return value.trim().toLowerCase();
}

function isCompletedStatus(status: string) {
  const normalized = normalizeEnvironmentName(status);
  return ['succeeded', 'partiallysucceeded', 'failed', 'canceled', 'rejected'].includes(normalized);
}

function isSuccessfulStatus(status: string) {
  const normalized = normalizeEnvironmentName(status);
  return ['succeeded', 'partiallysucceeded'].includes(normalized);
}

export async function fetchAdoDeploymentEnvironmentUpdates(input: {
  releaseDefinitionId?: number;
  limit: number;
  environments: string[];
  orgUrl?: string;
  project?: string;
  pat?: string;
}) {
  const releases = await fetchAdoReleaseStatus({
    releaseDefinitionId: input.releaseDefinitionId,
    limit: Math.min(input.limit, 20),
    orgUrl: input.orgUrl,
    project: input.project,
    pat: input.pat,
  });

  const targetEnvironments = input.environments
    .map((name) => name.trim())
    .filter(Boolean);

  const defaultEnvironments = targetEnvironments.length > 0 ? targetEnvironments : ['DEV', 'UAT', 'PROD'];

  const releaseUpdates = releases.map((release) => {
    const environments = defaultEnvironments.map((targetName) => {
      const found = release.environments.find((env) => normalizeEnvironmentName(env.name ?? '') === normalizeEnvironmentName(targetName));
      const status = found?.status ?? 'not-deployed';
      return {
        name: targetName,
        status,
        deploymentAttempts: found?.deploymentAttempts ?? 0,
        completed: isCompletedStatus(status),
        successful: isSuccessfulStatus(status),
      };
    });

    const completedCount = environments.filter((env) => env.completed).length;
    const successfulCount = environments.filter((env) => env.successful).length;

    return {
      id: release.id,
      name: release.name,
      status: release.status,
      definition: release.definition,
      createdOn: release.createdOn,
      modifiedOn: release.modifiedOn,
      environments,
      completedCount,
      successfulCount,
      allCompleted: completedCount === environments.length,
      allSuccessful: successfulCount === environments.length,
    };
  });

  const totals = {
    releases: releaseUpdates.length,
    allCompleted: releaseUpdates.filter((release) => release.allCompleted).length,
    allSuccessful: releaseUpdates.filter((release) => release.allSuccessful).length,
  };

  return {
    targetEnvironments: defaultEnvironments,
    releases: releaseUpdates,
    totals,
  };
}

export async function fetchAdoReleaseDefects(input: { wiql: string; limit: number; project?: string }) {
  const config = getConfig();
  ensureScopedQuery(input.wiql, 'wiql');
  const ado = ensureConfigured(config.azureDevOps, 'Azure DevOps is not configured.');
  const project = input.project ?? ado.project;
  const baseUrl = new URL(ado.orgUrl);

  const wiqlUrl = new URL(`/${project}/_apis/wit/wiql?api-version=7.1`, baseUrl);
  const wiqlResponse = await safeJsonFetch<{ workItems: Array<{ id: number }> }>(
    wiqlUrl,
    {
      method: 'POST',
      headers: {
        Authorization: patAuthHeader(ado.pat),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: input.wiql }),
    },
    'Azure DevOps WIQL defect query',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['api-version'],
    },
  );

  const ids = wiqlResponse.workItems.slice(0, Math.min(input.limit, config.maxItemsPerRequest)).map((item) => item.id);
  if (ids.length === 0) {
    return [];
  }

  const batchUrl = new URL(
    `/_apis/wit/workitems?ids=${ids.join(',')}&$expand=relations&api-version=7.1`,
    baseUrl,
  );
  const issuesResponse = await safeJsonFetch<AdoIssueResponse>(
    batchUrl,
    {
      method: 'GET',
      headers: {
        Authorization: patAuthHeader(ado.pat),
      },
    },
    'Azure DevOps issue fetch',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['ids', '$expand', 'api-version'],
    },
  );

  return issuesResponse.value.map((item) => ({
    id: item.id,
    title: String(item.fields['System.Title'] ?? `Issue ${item.id}`),
    type: String(item.fields['System.WorkItemType'] ?? 'Defect'),
    state: String(item.fields['System.State'] ?? 'New'),
    severity: String(item.fields['Microsoft.VSTS.Common.Severity'] ?? 'Low'),
    activeSince: item.fields['Microsoft.VSTS.Common.CreatedDate'],
    url: item.url,
  }));
}
