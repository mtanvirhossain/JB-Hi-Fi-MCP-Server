// Loads runtime Teams webhook configuration, system registry, and write-action flags.
import { getConfig, getSystemConfig } from '../core/config.js';
import { buildPostFingerprint, shouldSkipDuplicatePost } from '../core/postDeduper.js';
import { ensureAllowedUrl, maskSecrets } from '../core/security.js';

function buildAdaptiveCardPayload(text: string) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.5',
          body: [
            {
              type: 'TextBlock',
              wrap: true,
              text,
            },
          ],
        },
      },
    ],
  };
}

function resolveWebhookUrl(environment?: string, systemKey?: string) {
  const config = getConfig();
  const envKey = environment?.trim().toUpperCase();
  const system = getSystemConfig(systemKey);

  if (system?.teams) {
    if (envKey === 'DEV') return system.teams.devWebhookUrl;
    if (envKey === 'UAT') return system.teams.uatWebhookUrl;
    if (envKey === 'PROD') return system.teams.prodWebhookUrl;
  }

  if (envKey === 'DEV') return config.teams?.webhookDevUrl;
  if (envKey === 'UAT') return config.teams?.webhookUatUrl;
  if (envKey === 'PROD') return config.teams?.webhookProdUrl;

  return config.teams?.webhookUrl;
}

export async function postToTeamsWebhook(input: { text: string; environment?: string; systemKey?: string; dedupeKey?: string }) {
  const config = getConfig();
  const envKey = input.environment?.trim().toUpperCase();

  if (!config.enableWriteActions) {
    throw new Error('Write actions are disabled. Set ENABLE_WRITE_ACTIONS=true to allow Teams posting.');
  }

  if (envKey === 'PROD' && !config.enableProdWriteActions) {
    throw new Error('PROD write actions are disabled. Set ENABLE_PROD_WRITE_ACTIONS=true to allow PROD Teams posting.');
  }

  const webhookUrl = resolveWebhookUrl(input.environment, input.systemKey);
  if (!webhookUrl) {
    const suffix = [input.environment ? ` for ${input.environment}` : '', input.systemKey ? ` (system ${input.systemKey})` : ''].join('');
    throw new Error(`Teams webhook URL is not configured${suffix}.`);
  }

  const url = new URL(webhookUrl);
  ensureAllowedUrl(url);

  if (config.duplicatePostGuard.enabled) {
    const fingerprint = input.dedupeKey ?? buildPostFingerprint({
      environment: input.environment,
      systemKey: input.systemKey,
      text: input.text,
    });

    const duplicateCheck = await shouldSkipDuplicatePost({
      fingerprint,
      stateFilePath: config.duplicatePostGuard.stateFilePath,
      windowMinutes: config.duplicatePostGuard.windowMinutes,
    });

    if (duplicateCheck.duplicate) {
      return {
        posted: false,
        deduplicated: true,
        status: 208,
      };
    }
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json,text/plain,*/*',
      'User-Agent': 'jb-release-ops-mcp/0.1.0',
    },
    body: JSON.stringify(config.teams?.useAdaptiveCard ? buildAdaptiveCardPayload(input.text) : { text: input.text }),
    signal: AbortSignal.timeout(config.httpTimeoutMs),
  });

  if (!response.ok) {
    const body = maskSecrets(await response.text().catch(() => ''));
    throw new Error(`Teams webhook post failed with ${response.status} ${response.statusText}: ${body.slice(0, 300)}`);
  }

  return {
    posted: true,
    deduplicated: false,
    status: response.status,
  };
}

export async function postToEnvironmentTeamsChannels(input: {
  posts: Array<{ environment: string; text: string; systemKey?: string; dedupeKey?: string }>;
}) {
  const results = await Promise.all(
    input.posts.map(async (post) => {
      const result = await postToTeamsWebhook({
        text: post.text,
        environment: post.environment,
        systemKey: post.systemKey,
        dedupeKey: post.dedupeKey,
      });

      return {
        environment: post.environment,
        status: result.status,
      };
    }),
  );

  return results;
}