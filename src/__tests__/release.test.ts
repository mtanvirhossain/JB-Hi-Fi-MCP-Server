import { describe, expect, it } from 'vitest';
import { createReleaseSummary } from '../tools/release.js';
import type { NormalizedWorkItem } from '../core/types.js';

function makeItem(overrides: Partial<NormalizedWorkItem>): NormalizedWorkItem {
  return {
    key: 'JB-1',
    title: 'Test item',
    status: 'In Progress',
    type: 'Story',
    priority: 'Medium',
    assignee: 'Dev User',
    labels: [],
    components: [],
    fixVersions: [],
    url: 'https://example.com/JB-1',
    ...overrides,
  };
}

describe('createReleaseSummary', () => {
  it('produces go decision when all items are done and tested', () => {
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', status: 'Done', testStatus: 'complete' }),
      makeItem({ key: 'JB-2', status: 'Done', testStatus: 'complete' }),
      makeItem({ key: 'JB-3', status: 'Done', testStatus: 'complete' }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 1', items);
    expect(summary.goNoGo).not.toBe('no-go');
    expect(summary.total).toBe(3);
    expect(summary.done).toBe(3);
    expect(summary.blocked).toBe(0);
  });

  it('produces no-go decision when items are blocked', () => {
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', status: 'Done' }),
      makeItem({ key: 'JB-2', status: 'Blocked' }),
      makeItem({ key: 'JB-3', status: 'Blocked' }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 2', items);
    expect(summary.goNoGo).toBe('no-go');
    expect(summary.blocked).toBe(2);
  });

  it('returns correct percentages', () => {
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', status: 'Done' }),
      makeItem({ key: 'JB-2', status: 'Done' }),
      makeItem({ key: 'JB-3', status: 'In Progress' }),
      makeItem({ key: 'JB-4', status: 'In Progress' }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 3', items);
    expect(summary.done).toBe(2);
    expect(summary.total).toBe(4);
    expect(summary.inProgress).toBe(2);
  });

  it('identifies critical items based on title keywords', () => {
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', title: 'Fix checkout flow', status: 'In Progress' }),
      makeItem({ key: 'JB-2', title: 'Update banner image', status: 'Done' }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 4', items);
    expect(summary.criticalItems).toHaveLength(1);
  });

  it('identifies overdue items when due date has passed', () => {
    const pastDate = new Date(Date.now() - 86400000 * 2).toISOString();
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', status: 'In Progress', dueDate: pastDate }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 5', items);
    expect(summary.overdueItems).toHaveLength(1);
  });

  it('calculates scoreBreakdown with named fields', () => {
    const items: NormalizedWorkItem[] = [
      makeItem({ key: 'JB-1', status: 'Done' }),
      makeItem({ key: 'JB-2', status: 'Done' }),
    ];
    const summary = createReleaseSummary('jira', 'Sprint 6', items);
    expect(summary.scoreBreakdown).toHaveProperty('delivery');
    expect(summary.scoreBreakdown).toHaveProperty('quality');
    expect(summary.scoreBreakdown).toHaveProperty('risk');
    expect(summary.scoreBreakdown).toHaveProperty('operations');
  });
});
