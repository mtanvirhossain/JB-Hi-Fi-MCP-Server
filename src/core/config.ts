import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod/v4';

const currentFilePath = fileURLToPath(import.meta.url);
const entryFilePath = process.argv[1] ? path.resolve(process.argv[1]) : currentFilePath;
const entryDir = path.dirname(entryFilePath);

const candidateEnvPaths = [
  path.resolve(process.cwd(), '.env'),
  path.resolve(entryDir, '.env'),
  path.resolve(entryDir, '..', '.env'),
];

for (const envPath of candidateEnvPaths) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ALLOWED_HOSTS: z.string().min(1, 'ALLOWED_HOSTS is required'),
  ALLOW_INSECURE_HTTP: z.string().default('false'),
  HTTP_TIMEOUT_MS: z.string().default('15000'),
  HTTP_RETRY_COUNT: z.string().default('2'),
  HTTP_RETRY_BASE_MS: z.string().default('250'),
  HTTP_RATE_LIMIT_PER_SEC: z.string().default('8'),
  HTTP_RATE_LIMIT_BURST: z.string().default('8'),
  CACHE_TTL_MS: z.string().default('30000'),
  MAX_ITEMS_PER_REQUEST: z.string().default('100'),
  ENABLE_WRITE_ACTIONS: z.string().default('false'),
  ENABLE_PROD_WRITE_ACTIONS: z.string().default('false'),
  ENABLE_DUPLICATE_POST_GUARD: z.string().default('true'),
  DUPLICATE_POST_WINDOW_MINUTES: z.string().default('180'),
  DUPLICATE_POST_STATE_FILE: z.string().default('.cache/teams-post-state.json'),
  ALLOW_BROAD_QUERIES: z.string().default('false'),
  STARTUP_VALIDATE_CONNECTORS: z.string().default('false'),
  JIRA_BASE_URL: z.string().optional(),
  JIRA_EMAIL: z.string().optional(),
  JIRA_API_TOKEN: z.string().optional(),
  JIRA_FIELD_STORY_POINTS: z.string().default('customfield_10016'),
  JIRA_FIELD_SPRINT: z.string().default('customfield_10020'),
  JIRA_FIELD_RISK: z.string().default('customfield_10015'),
  JIRA_FIELD_EPIC_LINK: z.string().default('Epic Link'),
  JIRA_EXTRA_FIELDS: z.string().default(''),
  ADO_ORG_URL: z.string().optional(),
  ADO_PROJECT: z.string().optional(),
  ADO_PAT: z.string().optional(),
  GITHUB_TOKEN: z.string().optional(),
  TEAMS_WEBHOOK_URL: z.string().optional(),
  TEAMS_WEBHOOK_URL_DEV: z.string().optional(),
  TEAMS_WEBHOOK_URL_UAT: z.string().optional(),
  TEAMS_WEBHOOK_URL_PROD: z.string().optional(),
  SYSTEM_REGISTRY_JSON: z.string().default(''),
  TEAMS_USE_ADAPTIVE_CARD: z.string().default('true'),
  ALLOWED_JIRA_PATHS: z.string().default('/rest/api/3/search,/rest/api/3/field,/rest/api/3/field/search'),
  ALLOWED_ADO_PATHS: z.string().default('/_apis/wit/wiql,/_apis/wit/workitems,/_apis/build/builds,/_apis/release/releases'),
  ALLOWED_GITHUB_PATHS: z.string().default('/repos'),
});

const environmentNameSchema = z.enum(['DEV', 'UAT', 'PROD']);

const systemRegistryEntrySchema = z.object({
  key: z.string().min(1),
  displayName: z.string().optional(),
  ado: z.object({
    orgUrl: z.string().optional(),
    project: z.string().optional(),
    pat: z.string().optional(),
    releaseDefinitionId: z.number().int().positive().optional(),
    environments: z.array(environmentNameSchema).optional(),
  }).optional(),
  github: z.object({
    owner: z.string().min(1),
    repo: z.string().min(1),
    branch: z.string().optional(),
  }).optional(),
  jira: z.object({
    epicKey: z.string().optional(),
    jql: z.string().optional(),
    title: z.string().optional(),
    releaseIssueJqlTemplate: z.string().optional(),
  }).optional(),
  teams: z.object({
    devWebhookUrl: z.string().optional(),
    uatWebhookUrl: z.string().optional(),
    prodWebhookUrl: z.string().optional(),
  }).optional(),
});

export type SystemRegistryEntry = z.infer<typeof systemRegistryEntrySchema>;

export type AppConfig = {
  nodeEnv: 'development' | 'test' | 'production';
  allowedHosts: string[];
  allowInsecureHttp: boolean;
  httpTimeoutMs: number;
  httpRetryCount: number;
  httpRetryBaseMs: number;
  httpRateLimitPerSecond: number;
  httpRateLimitBurst: number;
  cacheTtlMs: number;
  maxItemsPerRequest: number;
  enableWriteActions: boolean;
  enableProdWriteActions: boolean;
  duplicatePostGuard: {
    enabled: boolean;
    windowMinutes: number;
    stateFilePath: string;
  };
  allowBroadQueries: boolean;
  startupValidateConnectors: boolean;
  connectorPolicies: {
    jira: { allowedPathPrefixes: string[] };
    azureDevOps: { allowedPathPrefixes: string[] };
    github: { allowedPathPrefixes: string[] };
  };
  jira?: {
    baseUrl: string;
    email: string;
    apiToken: string;
    fieldMap: {
      storyPoints: string;
      sprint: string;
      risk: string;
      epicLink: string;
    };
    extraFields: string[];
  };
  azureDevOps?: {
    orgUrl: string;
    project: string;
    pat: string;
  };
  github?: {
    token: string;
  };
  teams?: {
    webhookUrl: string;
    webhookDevUrl?: string;
    webhookUatUrl?: string;
    webhookProdUrl?: string;
    useAdaptiveCard: boolean;
  };
  systems: Record<string, SystemRegistryEntry>;
};

let cachedConfig: AppConfig | undefined;

function toBoolean(value: string) {
  return value.toLowerCase() === 'true';
}

function toList(value: string) {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function toPositiveInt(value: string, fallback: number) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseSystemRegistry(value: string): Record<string, SystemRegistryEntry> {
  if (!value.trim()) {
    return {};
  }

  const parsed = JSON.parse(value) as unknown;
  const asArray = z.array(systemRegistryEntrySchema).parse(parsed);
  const seenKeys = new Set<string>();

  return Object.fromEntries(
    asArray.map((entry) => {
      if (seenKeys.has(entry.key)) {
        throw new Error(`Duplicate system key in SYSTEM_REGISTRY_JSON: ${entry.key}`);
      }
      seenKeys.add(entry.key);

      return [
        entry.key,
        {
          ...entry,
          ado: entry.ado
            ? {
                ...entry.ado,
                environments: entry.ado.environments && entry.ado.environments.length > 0
                  ? entry.ado.environments
                  : ['DEV', 'UAT', 'PROD'],
              }
            : undefined,
        },
      ];
    }),
  );
}

export function clearConfigCache() {
  cachedConfig = undefined;
}

export function getConfig(): AppConfig {
  if (cachedConfig) {
    return cachedConfig;
  }

  const parsed = envSchema.parse(process.env);

  cachedConfig = {
    nodeEnv: parsed.NODE_ENV,
    allowedHosts: toList(parsed.ALLOWED_HOSTS).map((host) => host.toLowerCase()),
    allowInsecureHttp: toBoolean(parsed.ALLOW_INSECURE_HTTP),
    httpTimeoutMs: toPositiveInt(parsed.HTTP_TIMEOUT_MS, 15000),
    httpRetryCount: toPositiveInt(parsed.HTTP_RETRY_COUNT, 2),
    httpRetryBaseMs: toPositiveInt(parsed.HTTP_RETRY_BASE_MS, 250),
    httpRateLimitPerSecond: toPositiveInt(parsed.HTTP_RATE_LIMIT_PER_SEC, 8),
    duplicatePostGuard: {
      enabled: toBoolean(parsed.ENABLE_DUPLICATE_POST_GUARD),
      windowMinutes: toPositiveInt(parsed.DUPLICATE_POST_WINDOW_MINUTES, 180),
      stateFilePath: parsed.DUPLICATE_POST_STATE_FILE,
    },
    httpRateLimitBurst: toPositiveInt(parsed.HTTP_RATE_LIMIT_BURST, 8),
    cacheTtlMs: toPositiveInt(parsed.CACHE_TTL_MS, 30000),
    maxItemsPerRequest: Math.max(1, toPositiveInt(parsed.MAX_ITEMS_PER_REQUEST, 100)),
    enableWriteActions: toBoolean(parsed.ENABLE_WRITE_ACTIONS),
    enableProdWriteActions: toBoolean(parsed.ENABLE_PROD_WRITE_ACTIONS),
    allowBroadQueries: toBoolean(parsed.ALLOW_BROAD_QUERIES),
    startupValidateConnectors: toBoolean(parsed.STARTUP_VALIDATE_CONNECTORS),
    connectorPolicies: {
      jira: { allowedPathPrefixes: toList(parsed.ALLOWED_JIRA_PATHS) },
      azureDevOps: { allowedPathPrefixes: toList(parsed.ALLOWED_ADO_PATHS) },
      github: { allowedPathPrefixes: toList(parsed.ALLOWED_GITHUB_PATHS) },
    },
    jira: parsed.JIRA_BASE_URL && parsed.JIRA_EMAIL && parsed.JIRA_API_TOKEN
      ? {
          baseUrl: parsed.JIRA_BASE_URL,
          email: parsed.JIRA_EMAIL,
          apiToken: parsed.JIRA_API_TOKEN,
          fieldMap: {
            storyPoints: parsed.JIRA_FIELD_STORY_POINTS,
            sprint: parsed.JIRA_FIELD_SPRINT,
            risk: parsed.JIRA_FIELD_RISK,
            epicLink: parsed.JIRA_FIELD_EPIC_LINK,
          },
          extraFields: toList(parsed.JIRA_EXTRA_FIELDS),
        }
      : undefined,
    azureDevOps: parsed.ADO_ORG_URL && parsed.ADO_PROJECT && parsed.ADO_PAT
      ? {
          orgUrl: parsed.ADO_ORG_URL,
          project: parsed.ADO_PROJECT,
          pat: parsed.ADO_PAT,
        }
      : undefined,
    github: parsed.GITHUB_TOKEN
      ? {
          token: parsed.GITHUB_TOKEN,
        }
      : undefined,
    teams: parsed.TEAMS_WEBHOOK_URL || parsed.TEAMS_WEBHOOK_URL_DEV || parsed.TEAMS_WEBHOOK_URL_UAT || parsed.TEAMS_WEBHOOK_URL_PROD
      ? {
          webhookUrl: parsed.TEAMS_WEBHOOK_URL ?? '',
          webhookDevUrl: parsed.TEAMS_WEBHOOK_URL_DEV,
          webhookUatUrl: parsed.TEAMS_WEBHOOK_URL_UAT,
          webhookProdUrl: parsed.TEAMS_WEBHOOK_URL_PROD,
          useAdaptiveCard: toBoolean(parsed.TEAMS_USE_ADAPTIVE_CARD),
        }
      : undefined,
    systems: parseSystemRegistry(parsed.SYSTEM_REGISTRY_JSON),
  };

  return cachedConfig;
}

export function validateConfigShape(config: AppConfig) {
  const warnings: string[] = [];

  for (const host of config.allowedHosts) {
    if (host.includes('http://') || host.includes('https://')) {
      warnings.push(`ALLOWED_HOSTS should contain hostnames only, not schemes: ${host}`);
    }
  }

  if (config.jira?.extraFields.some((field) => !field.startsWith('customfield_') && !field.includes('.'))) {
    warnings.push('Some JIRA_EXTRA_FIELDS do not look like standard Jira field identifiers.');
  }

  if (config.enableWriteActions && !config.teams?.webhookUrl) {
    const hasDedicatedWebhooks = Boolean(config.teams?.webhookDevUrl && config.teams?.webhookUatUrl && config.teams?.webhookProdUrl);
    if (!hasDedicatedWebhooks) {
      warnings.push('ENABLE_WRITE_ACTIONS is true but Teams webhooks are incomplete. Configure TEAMS_WEBHOOK_URL or all dedicated TEAMS_WEBHOOK_URL_DEV/UAT/PROD values.');
    }
  }

  for (const [systemKey, system] of Object.entries(config.systems)) {
    if (system.teams) {
      const missingEnvironments = ['devWebhookUrl', 'uatWebhookUrl', 'prodWebhookUrl'].filter(
        (key) => !system.teams?.[key as 'devWebhookUrl' | 'uatWebhookUrl' | 'prodWebhookUrl'],
      );

      if (missingEnvironments.length > 0) {
        warnings.push(`System ${systemKey} has partial Teams routing. Prefer DEV/UAT/PROD webhooks for all three environments.`);
      }
    }

    if (system.ado) {
      const hasAnyOverride = Boolean(system.ado.orgUrl || system.ado.project || system.ado.pat);
      const hasAllOverrides = Boolean(system.ado.orgUrl && system.ado.project && system.ado.pat);
      if (hasAnyOverride && !hasAllOverrides) {
        warnings.push(`System ${systemKey} has partial ADO auth overrides. If overriding, provide ado.orgUrl, ado.project, and ado.pat together.`);
      }

      const environments = system.ado.environments ?? [];
      const expected = ['DEV', 'UAT', 'PROD'] as const;
      const missingExpected = expected.filter((environment) => !environments.includes(environment));
      if (missingExpected.length > 0) {
        warnings.push(`System ${systemKey} is missing ADO environments: ${missingExpected.join(', ')}.`);
      }
    }

    if (system.jira?.releaseIssueJqlTemplate && !system.jira.releaseIssueJqlTemplate.includes('{{buildNumber}}')) {
      warnings.push(`System ${systemKey} jira.releaseIssueJqlTemplate should include {{buildNumber}} placeholder.`);
    }

    if (!system.ado && !system.github && !system.jira) {
      warnings.push(`System ${systemKey} has no connector configuration (ado/github/jira).`);
    }
  }

  return warnings;
}

export function getSystemConfig(systemKey?: string) {
  if (!systemKey) {
    return undefined;
  }

  return getConfig().systems[systemKey];
}

export function listConfiguredSystems() {
  return Object.values(getConfig().systems);
}
