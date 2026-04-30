import { describe, expect, it, vi, beforeEach } from 'vitest';
import { maskSecrets, ensureScopedQuery, sanitizeErrorMessage } from '../core/security.js';

// Mock config so tests don't depend on env vars
vi.mock('../core/config.js', () => ({
  getConfig: () => ({
    allowBroadQueries: false,
    allowedHosts: ['jira.example.com', 'atlassian.net', 'api.github.com', 'dev.azure.com'],
    allowInsecureHttp: false,
    httpRetryCount: 0,
    httpRetryBaseMs: 100,
    cacheTtlMs: 0,
  }),
}));

describe('maskSecrets', () => {
  it('masks Bearer tokens', () => {
    expect(maskSecrets('Authorization: Bearer super-secret-token')).toBe('Authorization: Bearer ***');
  });

  it('masks Basic auth', () => {
    expect(maskSecrets('Authorization: Basic abc123==')).toBe('Authorization: Basic ***');
  });

  it('masks token= query params', () => {
    expect(maskSecrets('https://example.com?token=my-secret')).toBe('https://example.com?token=***');
  });

  it('masks api-token values', () => {
    expect(maskSecrets('api-token: xyzabc')).toBe('api-token: ***');
  });

  it('does not mask normal strings', () => {
    expect(maskSecrets('project = JB AND status = Done')).toBe('project = JB AND status = Done');
  });
});

describe('sanitizeErrorMessage', () => {
  it('masks secrets in error messages', () => {
    const error = new Error('Failed with Authorization: Bearer leaked-token');
    expect(sanitizeErrorMessage(error)).not.toContain('leaked-token');
  });

  it('handles non-Error values', () => {
    expect(sanitizeErrorMessage('raw string')).toBe('raw string');
  });
});

describe('ensureScopedQuery (JQL)', () => {
  it('accepts a scoped project query', () => {
    expect(() => ensureScopedQuery('project = JB AND status = "In Progress"', 'jql')).not.toThrow();
  });

  it('throws for a very short query', () => {
    expect(() => ensureScopedQuery('issuetype = Bug', 'jql')).toThrow(/broad/i);
  });

  it('throws when no scope signals are present', () => {
    expect(() => ensureScopedQuery('issuetype = Bug AND priority = High', 'jql')).toThrow(/broad/i);
  });

  it('accepts a fixVersion-scoped query', () => {
    expect(() => ensureScopedQuery('fixVersion = "2.5.0" AND status = Done', 'jql')).not.toThrow();
  });
});

describe('ensureScopedQuery (WIQL)', () => {
  it('accepts a scoped WIQL query', () => {
    expect(() =>
      ensureScopedQuery('SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = "JBHiFi"', 'wiql'),
    ).not.toThrow();
  });

  it('throws for an unscoped WIQL query', () => {
    expect(() => ensureScopedQuery('SELECT [System.Id] FROM WorkItems ORDER BY [System.Id]', 'wiql')).toThrow(/broad/i);
  });
});
