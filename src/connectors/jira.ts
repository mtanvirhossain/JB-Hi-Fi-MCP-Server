import { getConfig } from '../core/config.js';
import { extractTicketKeys, unique } from '../core/formatting.js';
import type { JiraFieldDefinition, NormalizedWorkItem } from '../core/types.js';
import { basicAuthHeader, ensureConfigured, ensureScopedQuery, safeJsonFetch } from '../core/security.js';

type JiraIssue = {
  key: string;
  self?: string;
  fields: {
    summary?: string;
    status?: { name?: string };
    issuetype?: { name?: string };
    assignee?: { displayName?: string } | null;
    priority?: { name?: string };
    labels?: string[];
    components?: Array<{ name?: string }>;
    fixVersions?: Array<{ name?: string }>;
    customfield_10016?: number; // Story Points (typical Jira field)
    customfield_10020?: { value?: string } | null; // Sprint
    duedate?: string;
    customfield_10015?: string; // Risk field (if configured)
    comment?: {
      comments?: Array<{
        body?: unknown;
        created?: string;
        updated?: string;
      }>;
    };
    issuelinks?: Array<{ type: { name?: string }; inwardIssue?: { key?: string }; outwardIssue?: { key?: string } }>;
  } & Record<string, unknown>;
};

type JiraSearchResponse = {
  issues: JiraIssue[];
};

type JiraFieldSearchResponse = {
  values: Array<{
    id: string;
    name: string;
    custom?: boolean;
    searchable?: boolean;
    clauseNames?: string[];
    schema?: { type?: string };
  }>;
};

function getConfiguredJiraFields() {
  const config = getConfig();
  const jira = ensureConfigured(config.jira, 'Jira is not configured. Set JIRA_BASE_URL, JIRA_EMAIL, and JIRA_API_TOKEN.');

  const defaultFields = [
    'summary',
    'status',
    'issuetype',
    'assignee',
    'priority',
    'labels',
    'components',
    'fixVersions',
    jira.fieldMap.storyPoints,
    jira.fieldMap.sprint,
    'duedate',
    jira.fieldMap.risk,
    'comment',
    'issuelinks',
  ];

  return {
    jira,
    fields: unique([...defaultFields, ...jira.extraFields]),
  };
}

function getFieldValue<T>(fields: Record<string, unknown>, key: string) {
  return fields[key] as T | undefined;
}

function parseSprintValue(value: unknown) {
  if (!value) {
    return undefined;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join(', ');
  }

  if (typeof value === 'object' && value && 'value' in value) {
    return String((value as { value?: string }).value ?? '');
  }

  return String(value);
}

function extractTextFromJiraCommentBody(body: unknown): string {
  if (!body) {
    return '';
  }

  if (typeof body === 'string') {
    return body;
  }

  if (Array.isArray(body)) {
    return body.map((node) => extractTextFromJiraCommentBody(node)).filter(Boolean).join(' ').trim();
  }

  if (typeof body !== 'object') {
    return '';
  }

  const node = body as { text?: string; content?: unknown[]; type?: string };
  const text = typeof node.text === 'string' ? node.text : '';
  const content = Array.isArray(node.content)
    ? node.content.map((child) => extractTextFromJiraCommentBody(child)).filter(Boolean).join(' ')
    : '';
  const hardBreak = node.type === 'hardBreak' ? '\n' : '';

  return `${text}${hardBreak}${content}`.trim();
}

function summarizeTestingEvidenceFromComments(comments: Array<{ body?: unknown; created?: string; updated?: string }> | undefined) {
  const qaPassSignals = ['qa passed', 'uat passed', 'test passed', 'tested and passed', 'verification complete', 'signed off', 'sign-off complete'];
  const qaFailSignals = ['qa failed', 'uat failed', 'test failed', 'failed in uat', 'reopened after test', 'testing failed'];
  const qaReadySignals = ['qa ready', 'ready for qa', 'ready for uat', 'uat ready', 'testing complete'];
  const qaInProgressSignals = ['qa in progress', 'uat in progress', 'testing in progress', 'in testing'];

  let passCount = 0;
  let failCount = 0;
  let readyCount = 0;
  let inProgressCount = 0;
  let latestCommentAt: string | undefined;

  for (const comment of comments ?? []) {
    const text = extractTextFromJiraCommentBody(comment.body).toLowerCase();
    if (!text) {
      continue;
    }

    if (qaPassSignals.some((signal) => text.includes(signal))) {
      passCount += 1;
    }
    if (qaFailSignals.some((signal) => text.includes(signal))) {
      failCount += 1;
    }
    if (qaReadySignals.some((signal) => text.includes(signal))) {
      readyCount += 1;
    }
    if (qaInProgressSignals.some((signal) => text.includes(signal))) {
      inProgressCount += 1;
    }

    const candidateTimestamp = comment.updated ?? comment.created;
    if (candidateTimestamp) {
      latestCommentAt = candidateTimestamp > (latestCommentAt ?? '') ? candidateTimestamp : latestCommentAt;
    }
  }

  return {
    passCount,
    failCount,
    readyCount,
    inProgressCount,
    latestCommentAt,
  };
}

function inferTestStatusFromCommentEvidence(evidence: {
  passCount: number;
  failCount: number;
  readyCount: number;
  inProgressCount: number;
}) {
  if (evidence.failCount > 0) {
    return 'in-progress' as const;
  }
  if (evidence.passCount > 0) {
    return 'complete' as const;
  }
  if (evidence.readyCount > 0) {
    return 'ready' as const;
  }
  if (evidence.inProgressCount > 0) {
    return 'in-progress' as const;
  }

  return undefined;
}

function extractTestMetricsFromComments(comments: Array<{ body?: unknown; created?: string; updated?: string }> | undefined) {
  const patterns = {
    passRate: /(\d+(?:\.\d+)?)\s*%\s*pass/i,
    testCounts: /(\d+)\s*(?:\/|of)\s*(\d+)\s*(?:tests?|tests passed|pass)/i,
    coverage: /(?:coverage|covered)[\s:]*(\d+(?:\.\d+)?)\s*%/i,
  };

  let passRate: number | undefined;
  let totalTests: number | undefined;
  let passedTests: number | undefined;
  let coverage: number | undefined;

  for (const comment of comments ?? []) {
    const text = extractTextFromJiraCommentBody(comment.body);
    if (!text) continue;

    const passRateMatch = text.match(patterns.passRate);
    if (passRateMatch && !passRate) {
      passRate = Math.min(100, Math.max(0, parseFloat(passRateMatch[1])));
    }

    const testCountsMatch = text.match(patterns.testCounts);
    if (testCountsMatch && !passedTests) {
      passedTests = parseInt(testCountsMatch[1], 10);
      totalTests = parseInt(testCountsMatch[2], 10);
    }

    const coverageMatch = text.match(patterns.coverage);
    if (coverageMatch && !coverage) {
      coverage = Math.min(100, Math.max(0, parseFloat(coverageMatch[1])));
    }
  }

  return { passRate, totalTests, passedTests, coverage };
}

function detectTestStatusConflict(status: string, evidence: {
  passCount: number;
  failCount: number;
  readyCount: number;
  inProgressCount: number;
}): { detected: boolean; statusSays: string; evidenceSays: string } {
  const statusLower = status.toLowerCase();
  const evidencePasses = evidence.passCount > 0;
  const evidenceFails = evidence.failCount > 0;
  const evidenceReady = evidence.readyCount > 0;
  const evidenceInProgress = evidence.inProgressCount > 0;

  // Conflict: status says ready/complete but evidence shows failures
  if ((statusLower.includes('ready') || statusLower.includes('complete') || statusLower.includes('done')) 
      && evidenceFails) {
    return {
      detected: true,
      statusSays: status,
      evidenceSays: 'tests failed',
    };
  }

  // Conflict: status says blocked/on-hold but evidence shows passed
  if ((statusLower.includes('blocked') || statusLower.includes('on hold')) && evidencePasses) {
    return {
      detected: true,
      statusSays: status,
      evidenceSays: 'tests passed',
    };
  }

  // Conflict: status says not-started/todo but evidence shows in-progress/passed
  if ((statusLower.includes('todo') || statusLower.includes('not-started')) && (evidenceInProgress || evidenceReady || evidencePasses)) {
    return {
      detected: true,
      statusSays: status,
      evidenceSays: 'testing in progress or passed',
    };
  }

  return { detected: false, statusSays: '', evidenceSays: '' };
}

export function buildEpicJql(epicKey: string) {
  const config = getConfig();
  const epicLinkField = config.jira?.fieldMap.epicLink ?? 'Epic Link';
  return `key = ${epicKey} OR parent = ${epicKey} OR "${epicLinkField}" = ${epicKey}`;
}

export function buildReleaseQaJql(version: string, statuses: string[] = ['In Progress', 'In Review', 'QA Ready', 'QA In Progress']) {
  const statusQuery = statuses.map((s) => `"${s}"`).join(',');
  return `fixVersion = "${version}" AND status in (${statusQuery})`;
}

export function buildCriticalPathJql(version: string, labels: string[] = ['critical', 'payment', 'checkout', 'order']) {
  const labelQuery = labels.map((l) => `"${l}"`).join(',');
  return `fixVersion = "${version}" AND (labels in (${labelQuery}) OR priority in (Highest, Critical)) AND status NOT IN (Done, Closed)`;
}

export async function discoverJiraFields(input: { query?: string; limit?: number } = {}): Promise<JiraFieldDefinition[]> {
  const config = getConfig();
  const { jira } = getConfiguredJiraFields();
  const url = new URL('/rest/api/3/field/search', jira.baseUrl);
  url.searchParams.set('maxResults', String(Math.min(input.limit ?? 100, config.maxItemsPerRequest)));
  if (input.query) {
    url.searchParams.set('query', input.query);
  }

  const response = await safeJsonFetch<JiraFieldSearchResponse>(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: basicAuthHeader(jira.email, jira.apiToken),
      },
    },
    'Jira field discovery',
    {
      allowedPathPrefixes: config.connectorPolicies.jira.allowedPathPrefixes,
      allowedQueryParams: ['maxResults', 'startAt', 'query', 'type'],
    },
  );

  return response.values.map((field) => ({
    id: field.id,
    name: field.name,
    custom: Boolean(field.custom),
    searchable: Boolean(field.searchable),
    clauseNames: field.clauseNames ?? [],
    schemaType: field.schema?.type,
  }));
}

export async function searchJiraIssues(input: { jql: string; limit: number }): Promise<NormalizedWorkItem[]> {
  const config = getConfig();
  ensureScopedQuery(input.jql, 'jql');
  const { jira, fields } = getConfiguredJiraFields();
  const baseUrl = new URL(jira.baseUrl);
  const url = new URL('/rest/api/3/search', baseUrl);

  const response = await safeJsonFetch<JiraSearchResponse>(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: basicAuthHeader(jira.email, jira.apiToken),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jql: input.jql,
        maxResults: Math.min(input.limit, config.maxItemsPerRequest),
        fields,
      }),
    },
    'Jira search',
    {
      allowedPathPrefixes: config.connectorPolicies.jira.allowedPathPrefixes,
      allowedQueryParams: [],
    },
  );

  return response.issues.map((issue) => {
    const linkedIssues = (issue.fields.issuelinks ?? []).map((link) => {
      const linkedKey = link.inwardIssue?.key ?? link.outwardIssue?.key;
      return linkedKey ? { key: linkedKey, type: link.type?.name ?? 'linked' } : null;
    }).filter(Boolean) as Array<{ key: string; type: string }>;

    const inferTestStatus = (status: string, labels: string[]): 'not-started' | 'in-progress' | 'ready' | 'complete' => {
      const normalized = status.toLowerCase();
      const labelStr = labels.join(' ').toLowerCase();
      if (normalized.includes('qa') && normalized.includes('done')) return 'complete';
      if (labelStr.includes('qa-ready') || labelStr.includes('test-ready')) return 'ready';
      if (normalized.includes('qa') || normalized.includes('test') || labelStr.includes('qa-in-progress')) return 'in-progress';
      return 'not-started';
    };

    const inferRiskLevel = (labels: string[], priority?: string): 'low' | 'medium' | 'high' | 'critical' => {
      const labelStr = labels.join(' ').toLowerCase();
      if (labelStr.includes('critical') || priority?.toLowerCase().includes('critical')) return 'critical';
      if (labelStr.includes('high-risk') || priority?.toLowerCase().includes('highest')) return 'high';
      if (labelStr.includes('medium-risk') || labelStr.includes('integration-test')) return 'medium';
      return 'low';
    };

    const storyPoints = getFieldValue<number>(issue.fields, jira.fieldMap.storyPoints);
    const sprint = parseSprintValue(getFieldValue<unknown>(issue.fields, jira.fieldMap.sprint));
    const riskField = getFieldValue<string>(issue.fields, jira.fieldMap.risk);
    const testingEvidence = summarizeTestingEvidenceFromComments(issue.fields.comment?.comments);
    const testMetrics = extractTestMetricsFromComments(issue.fields.comment?.comments);
    const commentDerivedTestStatus = inferTestStatusFromCommentEvidence(testingEvidence);
    const labels = unique(issue.fields.labels ?? []);
    const components = unique(issue.fields.components?.map((component) => component.name ?? '').filter(Boolean) ?? []);
    const domainHints = unique(extractTicketKeys([issue.key, issue.fields.summary ?? '', ...labels, ...components]));
    const status = issue.fields.status?.name ?? 'Unknown';

    const blocksCount = linkedIssues.filter((link) => link.type.toLowerCase().includes('blocks')).length;
    const blockedByCount = linkedIssues.filter((link) => link.type.toLowerCase().includes('is blocked by')).length;
    const conflict = detectTestStatusConflict(status, testingEvidence);

    return {
      key: issue.key,
      title: issue.fields.summary ?? issue.key,
      status,
      type: issue.fields.issuetype?.name ?? 'Issue',
      assignee: issue.fields.assignee?.displayName ?? undefined,
      priority: issue.fields.priority?.name ?? undefined,
      url: `${jira.baseUrl.replace(/\/$/, '')}/browse/${issue.key}`,
      labels,
      components,
      fixVersions: unique(issue.fields.fixVersions?.map((version) => version.name ?? '').filter(Boolean) ?? []),
      storyPoints,
      sprint,
      dueDate: issue.fields.duedate ?? undefined,
      riskLevel: riskField ? inferRiskLevel([riskField, ...labels], issue.fields.priority?.name) : inferRiskLevel(labels, issue.fields.priority?.name),
      testStatus: commentDerivedTestStatus ?? inferTestStatus(status, labels),
      linkedIssues,
      domainHints,
      testingEvidence: {
        ...testingEvidence,
        testMetrics,
      },
      customFields: Object.fromEntries(
        Object.entries(issue.fields).filter(([key]) => key.startsWith('customfield_')),
      ),
      testStatusConflict: conflict.detected ? conflict : undefined,
      dependencyImpact: blocksCount > 0 || blockedByCount > 0 ? {
        blocksCount,
        blockedByCount,
        affectedComponents: components,
      } : undefined,
    };
  });
}

export const jiraCommentParsing = {
  extractTextFromJiraCommentBody,
  summarizeTestingEvidenceFromComments,
};
