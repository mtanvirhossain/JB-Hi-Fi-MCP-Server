// Reads the latest ADO release deployment data for the target environments.
import { fetchAdoDeploymentEnvironmentUpdates } from '../connectors/azureDevopsRelease.js';
// Reads configured system registry entries for multi-system automation.
import { getSystemConfig, listConfiguredSystems } from '../core/config.js';
// Posts environment-specific deployment updates to the correct Teams channels.
import { postToEnvironmentTeamsChannels } from '../connectors/teams.js';
// Writes structured automation logs to stderr.
import { logger } from '../core/logger.js';
// Formats ADO deployment data into summary text and per-environment Teams messages.
import { buildAdoDeploymentSummaryText, buildAdoEnvironmentTeamsPost } from '../tools/adoDeploymentUpdates.js';

function parseOptionalInt(value: string | undefined, label: string) {
  if (!value) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${label} must be a valid integer if provided.`);
  }

  return parsed;
}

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

async function main() {
  const systemKeys = (process.env.SYSTEM_KEYS ?? process.env.SYSTEM_KEY ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (systemKeys.length > 0) {
    for (const systemKey of systemKeys) {
      const system = getSystemConfig(systemKey);
      if (!system?.ado) {
        throw new Error(`System ${systemKey} does not have Azure DevOps configuration.`);
      }

      const limit = parsePositiveInt(process.env.ADO_DEPLOYMENT_LIMIT, 5, 'ADO_DEPLOYMENT_LIMIT');
      const environments = system.ado.environments ?? ['DEV', 'UAT', 'PROD'];
      const audienceEnv = process.env.TEAMS_DEPLOYMENT_AUDIENCE ?? 'support';
      if (!['business', 'support', 'engineering'].includes(audienceEnv)) {
        throw new Error('TEAMS_DEPLOYMENT_AUDIENCE must be one of: business, support, engineering.');
      }

      const audience = audienceEnv as 'business' | 'support' | 'engineering';
      const title = process.env.TEAMS_DEPLOYMENT_TITLE ?? system.displayName;

      const updates = await fetchAdoDeploymentEnvironmentUpdates({
        releaseDefinitionId: system.ado.releaseDefinitionId,
        limit,
        environments,
        orgUrl: system.ado.orgUrl,
        project: system.ado.project,
        pat: system.ado.pat,
      });

      const posts = environments.map((environment) => ({
        environment,
        systemKey,
        text: buildAdoEnvironmentTeamsPost({
          updates,
          environment,
          audience,
          title,
        }),
      }));

      const posted = await postToEnvironmentTeamsChannels({ posts });
      const summary = buildAdoDeploymentSummaryText(updates);
      logger.info('ADO deployment updates posted to Teams channels', {
        systemKey,
        environments: posted.map((item) => item.environment),
      });
      logger.info('ADO deployment update summary generated', { systemKey, summary });
    }

    return;
  }

  if (listConfiguredSystems().some((system) => system.ado)) {
    logger.info('System registry detected but no SYSTEM_KEY/SYSTEM_KEYS provided. Falling back to legacy single-system env mode.');
  }

  const releaseDefinitionId = parseOptionalInt(process.env.ADO_RELEASE_DEFINITION_ID, 'ADO_RELEASE_DEFINITION_ID');
  const limit = parsePositiveInt(process.env.ADO_DEPLOYMENT_LIMIT, 5, 'ADO_DEPLOYMENT_LIMIT');
  const environments = (process.env.ADO_DEPLOYMENT_ENVIRONMENTS ?? 'DEV,UAT,PROD')
    .split(',')
    .map((env) => env.trim())
    .filter(Boolean);

  const audienceEnv = process.env.TEAMS_DEPLOYMENT_AUDIENCE ?? 'support';
  if (!['business', 'support', 'engineering'].includes(audienceEnv)) {
    throw new Error('TEAMS_DEPLOYMENT_AUDIENCE must be one of: business, support, engineering.');
  }

  const audience = audienceEnv as 'business' | 'support' | 'engineering';
  const title = process.env.TEAMS_DEPLOYMENT_TITLE;

  const updates = await fetchAdoDeploymentEnvironmentUpdates({
    releaseDefinitionId,
    limit,
    environments,
  });

  const posts = environments.map((environment) => ({
    environment,
    text: buildAdoEnvironmentTeamsPost({
      updates,
      environment,
      audience,
      title,
    }),
  }));

  const posted = await postToEnvironmentTeamsChannels({ posts });

  const summary = buildAdoDeploymentSummaryText(updates);
  logger.info('ADO deployment updates posted to Teams channels', {
    environments: posted.map((item) => item.environment),
  });
  logger.info('ADO deployment update summary generated', { summary });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  logger.error('Deployment automation failed', { error: message });
  process.exit(1);
});
