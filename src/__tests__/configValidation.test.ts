import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { clearConfigCache, getConfig, validateConfigShape } from '../core/config.js';

describe('config validation', () => {
  beforeEach(() => {
    clearConfigCache();
  });

  afterEach(() => {
    clearConfigCache();
  });

  describe('SYSTEM_REGISTRY_JSON validation', () => {
    it('detects duplicate system keys', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        { key: 'payments', displayName: 'Payments' },
        { key: 'payments', displayName: 'Duplicate' },
      ]);

      expect(() => {
        getConfig();
      }).toThrow('Duplicate system key in SYSTEM_REGISTRY_JSON: payments');
    });

    it('validates and parses valid system registry', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'payments',
          displayName: 'Payments System',
          ado: {
            project: 'Payments',
            releaseDefinitionId: 12,
            environments: ['DEV', 'UAT', 'PROD'],
          },
        },
      ]);

      const config = getConfig();
      expect(config.systems.payments).toBeDefined();
      expect(config.systems.payments.displayName).toBe('Payments System');
    });

    it('warns about partial ADO auth overrides', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'test',
          ado: {
            project: 'Test',
            releaseDefinitionId: 1,
            orgUrl: 'https://dev.azure.com/myorg',
          },
        },
      ]);

      const config = getConfig();
      const warnings = validateConfigShape(config);
      expect(warnings.some((w) => w.includes('partial ADO auth'))).toBe(true);
    });

    it('warns about incomplete DEV/UAT/PROD environments', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'incomplete',
          ado: {
            project: 'Test',
            releaseDefinitionId: 1,
            environments: ['DEV'],
          },
        },
      ]);

      const config = getConfig();
      const warnings = validateConfigShape(config);
      expect(warnings.some((w) => w.includes('missing ADO environments'))).toBe(true);
    });

    it('warns about missing releaseIssueJqlTemplate placeholder', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'nolaceholder',
          jira: {
            releaseIssueJqlTemplate: 'project = TEST AND status = Closed',
          },
        },
      ]);

      const config = getConfig();
      const warnings = validateConfigShape(config);
      expect(warnings.some((w) => w.includes('{{buildNumber}}')));
    });

    it('warns about systems with no connectors', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'empty',
          displayName: 'Empty System',
        },
      ]);

      const config = getConfig();
      const warnings = validateConfigShape(config);
      expect(warnings.some((w) => w.includes('has no connector configuration'))).toBe(true);
    });

    it('warns about partial Teams routing', () => {
      process.env.SYSTEM_REGISTRY_JSON = JSON.stringify([
        {
          key: 'partial',
          teams: {
            devWebhookUrl: 'https://...',
          },
        },
      ]);

      const config = getConfig();
      const warnings = validateConfigShape(config);
      expect(warnings.some((w) => w.includes('partial Teams routing'))).toBe(true);
    });
  });

  describe('duplicate post guard config', () => {
    it('defaults are sensible', () => {
      process.env.ENABLE_DUPLICATE_POST_GUARD = 'true';
      process.env.DUPLICATE_POST_WINDOW_MINUTES = '180';
      process.env.DUPLICATE_POST_STATE_FILE = '.cache/teams-post-state.json';

      const config = getConfig();
      expect(config.duplicatePostGuard.enabled).toBe(true);
      expect(config.duplicatePostGuard.windowMinutes).toBe(180);
      expect(config.duplicatePostGuard.stateFilePath).toBe('.cache/teams-post-state.json');
    });

    it('can be disabled', () => {
      process.env.ENABLE_DUPLICATE_POST_GUARD = 'false';
      const config = getConfig();
      expect(config.duplicatePostGuard.enabled).toBe(false);
    });

    it('accepts custom window and state file', () => {
      process.env.DUPLICATE_POST_WINDOW_MINUTES = '30';
      process.env.DUPLICATE_POST_STATE_FILE = '/tmp/custom-state.json';

      const config = getConfig();
      expect(config.duplicatePostGuard.windowMinutes).toBe(30);
      expect(config.duplicatePostGuard.stateFilePath).toBe('/tmp/custom-state.json');
    });
  });
});
