import { getConfig, validateConfigShape } from './config.js';
import { logger } from './logger.js';
import { ensureAllowedUrl, maskSecrets } from './security.js';

type ConnectorPingResult = {
  name: string;
  configured: boolean;
  reachable: boolean;
  warning?: string;
};

function validateBaseUrl(urlValue: string | undefined, label: string) {
  if (!urlValue) {
    return undefined;
  }

  try {
    const url = new URL(urlValue);
    ensureAllowedUrl(url);
    return undefined;
  } catch (error) {
    return `${label} is invalid or not allowlisted: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function pingConnector(name: string, configured: boolean, pingFn: () => Promise<void>): Promise<ConnectorPingResult> {
  if (!configured) {
    return { name, configured: false, reachable: false };
  }

  try {
    await pingFn();
    return { name, configured: true, reachable: true };
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    return {
      name,
      configured: true,
      reachable: false,
      warning: maskSecrets(rawMessage).slice(0, 200),
    };
  }
}

export async function runStartupValidation(pingConnectors = false) {
  const config = getConfig();
  const configWarnings = validateConfigShape(config);

  const urlWarnings = [
    validateBaseUrl(config.jira?.baseUrl, 'Jira base URL'),
    validateBaseUrl(config.azureDevOps?.orgUrl, 'Azure DevOps org URL'),
  ].filter(Boolean) as string[];

  for (const warning of [...configWarnings, ...urlWarnings]) {
    logger.warn('Startup config warning', { warning });
  }

  const pingResults: ConnectorPingResult[] = [];

  if (pingConnectors) {
    const jiraResult = await pingConnector('Jira', Boolean(config.jira), async () => {
      if (!config.jira) {
        return;
      }
      const url = new URL('/rest/api/3/myself', config.jira.baseUrl);
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.jira.email}:${config.jira.apiToken}`).toString('base64')}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        throw new Error(`Jira responded with ${response.status}`);
      }
    });
    pingResults.push(jiraResult);

    const adoResult = await pingConnector('Azure DevOps', Boolean(config.azureDevOps), async () => {
      if (!config.azureDevOps) {
        return;
      }
      const url = new URL(`/${config.azureDevOps.project}/_apis/projects?api-version=7.1`, config.azureDevOps.orgUrl);
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Basic ${Buffer.from(`:${config.azureDevOps.pat}`).toString('base64')}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        throw new Error(`Azure DevOps responded with ${response.status}`);
      }
    });
    pingResults.push(adoResult);

    const githubResult = await pingConnector('GitHub', Boolean(config.github), async () => {
      if (!config.github) {
        return;
      }
      const url = new URL('/user', 'https://api.github.com');
      const response = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${config.github.token}`,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        throw new Error(`GitHub responded with ${response.status}`);
      }
    });
    pingResults.push(githubResult);

    for (const result of pingResults) {
      if (!result.configured) {
        logger.info(`Connector not configured: ${result.name}`);
      } else if (result.reachable) {
        logger.info(`Connector reachable: ${result.name}`);
      } else {
        logger.warn(`Connector unreachable: ${result.name}`, result.warning);
      }
    }
  }

  return {
    warnings: [...configWarnings, ...urlWarnings],
    pingResults,
  };
}
