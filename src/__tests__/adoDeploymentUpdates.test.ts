import { describe, it, expect } from 'vitest';
import { buildAdoEnvironmentTeamsPost } from '../tools/adoDeploymentUpdates.js';

describe('adoDeploymentUpdates', () => {
  describe('buildAdoEnvironmentTeamsPost', () => {
    const mockUpdates = {
      targetEnvironments: ['DEV', 'UAT', 'PROD'],
      releases: [
        {
          id: 1,
          name: 'Release-1',
          status: 'succeeded',
          definition: 'Release-Def-1',
          createdOn: '2025-04-30T09:00:00Z',
          modifiedOn: '2025-04-30T10:00:00Z',
          environments: [
            { name: 'DEV', status: 'succeeded', deploymentAttempts: 1, completed: true, successful: true },
            { name: 'UAT', status: 'notStarted', deploymentAttempts: 0, completed: false, successful: false },
            { name: 'PROD', status: 'notStarted', deploymentAttempts: 0, completed: false, successful: false },
          ],
          completedCount: 1,
          successfulCount: 1,
          allCompleted: false,
          allSuccessful: false,
        },
        {
          id: 2,
          name: 'Release-2',
          status: 'inProgress',
          definition: 'Release-Def-2',
          createdOn: '2025-04-30T09:30:00Z',
          environments: [
            { name: 'DEV', status: 'succeeded', deploymentAttempts: 1, completed: true, successful: true },
            { name: 'UAT', status: 'inProgress', deploymentAttempts: 1, completed: false, successful: false },
            { name: 'PROD', status: 'notStarted', deploymentAttempts: 0, completed: false, successful: false },
          ],
          completedCount: 1,
          successfulCount: 1,
          allCompleted: false,
          allSuccessful: false,
        },
        {
          id: 3,
          name: 'Release-3',
          status: 'failed',
          definition: 'Release-Def-3',
          createdOn: '2025-04-30T08:00:00Z',
          environments: [
            { name: 'DEV', status: 'succeeded', deploymentAttempts: 1, completed: true, successful: true },
            { name: 'UAT', status: 'succeeded', deploymentAttempts: 1, completed: true, successful: true },
            { name: 'PROD', status: 'failed', deploymentAttempts: 2, completed: true, successful: false },
          ],
          completedCount: 3,
          successfulCount: 2,
          allCompleted: true,
          allSuccessful: false,
        },
      ],
      totals: {
        releases: 3,
        allCompleted: 1,
        allSuccessful: 0,
      },
    };

    it('should include environment name', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      expect(text).toContain('DEV');
    });

    it('should show deployment status', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      expect(text.toLowerCase()).toMatch(/status|deploy|environment/);
    });

    it('should vary content by audience: support', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'UAT',
        audience: 'support',
      });

      expect(text.toLowerCase()).toContain('monitor');
    });

    it('should vary content by audience: engineering', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'engineering',
      });

      expect(text.toLowerCase()).toContain('review');
    });

    it('should vary content by audience: business', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'PROD',
        audience: 'business',
      });

      expect(text.toLowerCase()).toContain('review');
    });

    it('should include custom title when provided', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
        title: 'April 30 Deployment Summary',
      });

      expect(text).toContain('April 30 Deployment Summary');
    });

    it('should use default title when none provided', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      expect(text).toContain('DEV Deployment Update');
    });

    it('should handle missing releases gracefully', () => {
      const emptyUpdates = {
        targetEnvironments: ['DEV'],
        releases: [],
        totals: { releases: 0, allCompleted: 0, allSuccessful: 0 },
      };

      const text = buildAdoEnvironmentTeamsPost({
        updates: emptyUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      expect(text).toBeDefined();
      expect(text.length).toBeGreaterThan(0);
    });

    it('should show success for completed environments', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      // DEV is successful
      expect(text.toLowerCase()).toMatch(/success|completed/);
    });

    it('should show in-progress for partial deployments', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'UAT',
        audience: 'support',
      });

      // UAT has some in progress
      expect(text.toLowerCase()).toMatch(/progress|pending/);
    });

    it('should show failure for failed deployments', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'PROD',
        audience: 'support',
      });

      // PROD is failed
      expect(text.toLowerCase()).toMatch(/failed|not successful/);
    });

    it('should be markdown format', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      // Should not have HTML tags
      expect(text).not.toMatch(/<[^>]+>/);
      // Should be plain text or markdown
      expect(text.length).toBeGreaterThan(10);
    });

    it('should handle each environment independently', () => {
      const devText = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      const prodText = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'PROD',
        audience: 'support',
      });

      // Should be different (different statuses)
      expect(devText).not.toEqual(prodText);
    });

    it('should be suitable for Teams posting', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      // Should be reasonable length for a Teams message
      expect(text.length).toBeGreaterThan(50);
      expect(text.length).toBeLessThan(5000);
    });

    it('should include release details', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'DEV',
        audience: 'support',
      });

      // Should show release names from the mock data
      expect(text.toLowerCase()).toContain('release');
    });

    it('should include recommended action', () => {
      const text = buildAdoEnvironmentTeamsPost({
        updates: mockUpdates,
        environment: 'PROD',
        audience: 'support',
      });

      expect(text.toLowerCase()).toMatch(/recommended|action|standby/);
    });
  });
});
