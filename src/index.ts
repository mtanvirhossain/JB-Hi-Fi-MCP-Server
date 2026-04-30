// MCP server implementation used to register tools, prompts, and resources.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
// Stdio transport keeps the server compatible with MCP desktop/editor clients.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
// Zod provides runtime validation for MCP tool input schemas.
import * as z from 'zod/v4';

// Jira readers and query builders used across planning and reporting tools.
import { buildEpicJql, searchJiraIssues } from './connectors/jira.js';
// Central runtime configuration loader for env-driven behaviour.
import { getConfig } from './core/config.js';
// Structured logger that writes safe JSON logs to stderr.
import { logger } from './core/logger.js';
// Reusable MCP prompt templates exposed to compatible clients.
import { promptTemplates } from './prompts/templates.js';
// Release scoring and summary helpers.
import { createReleaseSummary, releaseSummaryToText } from './tools/release.js';
// Optional startup connector validation for safer production boot.
import { runStartupValidation } from './core/startup.js';
// Separate registrar for deployment/failure/Teams operational tools.
import { registerOperationsTools } from './server/registerOperationsTools.js';

const server = new McpServer(
  {
    name: 'jb-release-ops-mcp',
    version: '0.1.0',
  },
  {
    capabilities: {
      logging: {},
    },
    instructions:
      'Secure read-only QA and release MCP server focused on daily automation: post Azure DevOps deployment status to Teams, post GitHub merge status to Teams, and analyze Jira release readiness then post to Teams.',
  },
);

server.registerTool(
  'health_check',
  {
    title: 'Health check',
    description: 'Returns current service health, timestamp, and safe runtime flags.',
    inputSchema: {},
  },
  async () => {
    const config = getConfig();
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              status: 'ok',
              service: 'jb-release-ops-mcp',
              timestamp: new Date().toISOString(),
              writeActionsEnabled: config.enableWriteActions,
              prodWriteActionsEnabled: config.enableProdWriteActions,
              adaptiveCardsEnabled: config.teams?.useAdaptiveCard ?? false,
            },
            null,
            2,
          ),
        },
      ],
    };
  },
);

server.registerTool(
  'plan_release_from_jira',
  {
    title: 'Plan release from Jira',
    description: 'Builds a release status summary from Jira stories, bugs, or epic scope. Good for QA and release planning.',
    inputSchema: {
      title: z.string().optional().describe('Friendly release name'),
      jql: z.string().optional().describe('Jira JQL for the release scope'),
      epicKey: z.string().optional().describe('Epic key if you want the server to build a basic epic-scope query'),
      limit: z.number().int().min(1).max(100).default(50),
      doneStatuses: z.array(z.string()).optional(),
      blockedStatuses: z.array(z.string()).optional(),
      criticalKeywords: z.array(z.string()).optional(),
    },
  },
  async ({ title, jql, epicKey, limit, doneStatuses, blockedStatuses, criticalKeywords }) => {
    const query = jql ?? (epicKey ? buildEpicJql(epicKey) : undefined);
    if (!query) {
      throw new Error('Provide either jql or epicKey.');
    }

    const items = await searchJiraIssues({ jql: query, limit });
    const summary = createReleaseSummary('jira', title ?? epicKey ?? 'Jira release scope', items, {
      doneStatuses,
      blockedStatuses,
      criticalKeywords,
    });

    return {
      content: [{ type: 'text', text: releaseSummaryToText(summary, items) }],
    };
  },
);


registerOperationsTools(server);

server.registerResource(
  'security-guidelines',
  'qa-release://security-guidelines',
  {
    title: 'Security guidelines',
    description: 'Read-only integration and internal-system security guidance.',
    mimeType: 'text/plain',
  },
  async () => ({
    contents: [
      {
        uri: 'qa-release://security-guidelines',
        text: [
          'Security-first MCP guidelines',
          '- Use dedicated service accounts',
          '- Grant read-only scopes where possible',
          '- Keep ALLOWED_HOSTS tightly scoped',
          '- Keep HTTPS enforced unless using explicitly approved localhost testing',
          '- Never pass secrets as tool inputs',
          '- Keep logs on stderr only in stdio mode',
          '- Review outputs before posting release communications',
          '- Place tokens in vault-backed environment variables',
          '- Prefer internal reverse proxies or gateways for internal systems',
          '- Perform dependency and secret scanning before production use',
        ].join('\n'),
      },
    ],
  }),
);

server.registerResource(
  'non-technical-playbook',
  'qa-release://non-technical-playbook',
  {
    title: 'Non-technical playbook',
    description: 'Simple examples for product, support, and business users.',
    mimeType: 'text/plain',
  },
  async () => ({
    contents: [
      {
        uri: 'qa-release://non-technical-playbook',
        text: [
          'Simple requests people can ask the MCP host',
          '- Check whether this Jira release scope is ready',
          '- Post the latest Azure DevOps deployment status to Teams',
          '- Post GitHub merge status for main to the DEV Teams channel',
          '- Post Jira release readiness for epic JB-500 to Teams',
          '- Show the blocked Jira items that are preventing release readiness',
        ].join('\n'),
      },
    ],
  }),
);

server.registerPrompt(
  'release-readiness-check',
  {
    title: 'Release readiness check',
    description: 'Prompt template for assessing go/no-go and communicating risk.',
    argsSchema: {
      scopeTitle: z.string().describe('Release name or scope label'),
      audience: z.enum(['business', 'support', 'engineering']).default('engineering'),
    },
  },
  async ({ scopeTitle, audience }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `${promptTemplates.releaseReadiness}\nScope: ${scopeTitle}\nAudience: ${audience}`,
        },
      },
    ],
  }),
);

server.registerPrompt(
  'business-friendly-release-post',
  {
    title: 'Business-friendly release update',
    description: 'Prompt template for turning release readiness analysis into a simple stakeholder update.',
    argsSchema: {
      scopeTitle: z.string().describe('Release name or scope label'),
      channel: z.enum(['teams']).default('teams'),
    },
  },
  async ({ scopeTitle, channel }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `${promptTemplates.releasePost}\nScope: ${scopeTitle}\nChannel: ${channel}`,
        },
      },
    ],
  }),
);

async function main() {
  const config = getConfig();
  logger.info('Starting MCP server', {
    nodeEnv: config.nodeEnv,
    allowedHosts: config.allowedHosts,
    readOnly: !config.enableWriteActions,
  });

  await runStartupValidation(config.startupValidateConnectors);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info('JB Release Ops MCP running on stdio');
}

main().catch((error) => {
  logger.error('Fatal error while starting MCP server', {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
