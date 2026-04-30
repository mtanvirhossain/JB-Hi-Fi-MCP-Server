import { getConfig } from '../core/config.js';
import type { NormalizedWorkItem } from '../core/types.js';
import { extractTicketKeys, unique } from '../core/formatting.js';
import { ensureConfigured, ensureScopedQuery, patAuthHeader, safeJsonFetch } from '../core/security.js';

type WiqlResult = {
  workItems: Array<{ id: number }>;
};

type WorkItemBatchResponse = {
  value: Array<{
    id: number;
    fields: Record<string, unknown>;
    url?: string;
  }>;
};

const REQUESTED_FIELDS = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.WorkItemType',
  'System.AssignedTo',
  'Microsoft.VSTS.Common.Priority',
  'System.Tags',
  'System.AreaPath',
  'System.IterationPath',
];

export async function queryAzureDevOpsWorkItems(input: {
  wiql: string;
  limit: number;
  project?: string;
}): Promise<NormalizedWorkItem[]> {
  const config = getConfig();
  ensureScopedQuery(input.wiql, 'wiql');
  const ado = ensureConfigured(
    config.azureDevOps,
    'Azure DevOps is not configured. Set ADO_ORG_URL, ADO_PROJECT, and ADO_PAT.',
  );

  const project = input.project ?? ado.project;
  const baseUrl = new URL(ado.orgUrl);
  const wiqlUrl = new URL(`/${project}/_apis/wit/wiql?api-version=7.1`, baseUrl);
  const wiqlResponse = await safeJsonFetch<WiqlResult>(
    wiqlUrl,
    {
      method: 'POST',
      headers: {
        Authorization: patAuthHeader(ado.pat),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: input.wiql }),
    },
    'Azure DevOps WIQL query',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['api-version'],
    },
  );

  const ids = wiqlResponse.workItems.slice(0, Math.min(input.limit, config.maxItemsPerRequest)).map((item) => item.id);
  if (ids.length === 0) {
    return [];
  }

  const batchUrl = new URL(`/_apis/wit/workitems?ids=${ids.join(',')}&fields=${REQUESTED_FIELDS.join(',')}&api-version=7.1`, baseUrl);
  const itemsResponse = await safeJsonFetch<WorkItemBatchResponse>(
    batchUrl,
    {
      method: 'GET',
      headers: {
        Authorization: patAuthHeader(ado.pat),
      },
    },
    'Azure DevOps work item fetch',
    {
      allowedPathPrefixes: config.connectorPolicies.azureDevOps.allowedPathPrefixes,
      allowedQueryParams: ['ids', 'fields', 'api-version'],
    },
  );

  return itemsResponse.value.map((item) => {
    const assignedTo = item.fields['System.AssignedTo'];
    const assignedName = typeof assignedTo === 'object' && assignedTo && 'displayName' in assignedTo
      ? String((assignedTo as { displayName?: string }).displayName ?? '')
      : typeof assignedTo === 'string'
        ? assignedTo
        : undefined;

    const tags = String(item.fields['System.Tags'] ?? '')
      .split(';')
      .map((tag) => tag.trim())
      .filter(Boolean);

    const title = String(item.fields['System.Title'] ?? `Work item ${item.id}`);
    const areaPath = String(item.fields['System.AreaPath'] ?? '');
    const domainHints = extractTicketKeys([title, ...tags, areaPath]);

    return {
      key: String(item.fields['System.Id'] ?? item.id),
      title,
      status: String(item.fields['System.State'] ?? 'Unknown'),
      type: String(item.fields['System.WorkItemType'] ?? 'Work Item'),
      assignee: assignedName,
      priority: String(item.fields['Microsoft.VSTS.Common.Priority'] ?? ''),
      url: item.url,
      labels: unique(tags),
      components: unique([areaPath].filter(Boolean)),
      fixVersions: unique([String(item.fields['System.IterationPath'] ?? '')].filter(Boolean)),
      domainHints: unique(domainHints),
    };
  });
}
