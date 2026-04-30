import { describe, it, expect } from 'vitest';
import { jiraCommentParsing } from '../connectors/jira.js';

const { extractTextFromJiraCommentBody, summarizeTestingEvidenceFromComments } = jiraCommentParsing;

describe('Jira comment parsing', () => {
  describe('extractTextFromJiraCommentBody', () => {
    it('extracts string directly', () => {
      const text = extractTextFromJiraCommentBody('qa passed in uat');
      expect(text).toContain('qa passed');
    });

    it('extracts text from rich body node structure', () => {
      const body = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'QA Passed' },
              { type: 'hardBreak' },
              { type: 'text', text: 'All tests passed' },
            ],
          },
        ],
      };

      const text = extractTextFromJiraCommentBody(body);
      expect(text).toContain('QA Passed');
      expect(text).toContain('All tests passed');
    });

    it('handles empty and undefined body', () => {
      expect(extractTextFromJiraCommentBody('')).toBe('');
      expect(extractTextFromJiraCommentBody(undefined)).toBe('');
      expect(extractTextFromJiraCommentBody(null)).toBe('');
    });

    it('extracts from arrays', () => {
      const body = [
        { type: 'text', text: 'First part' },
        { type: 'text', text: 'Second part' },
      ];
      const text = extractTextFromJiraCommentBody(body);
      expect(text).toContain('First part');
      expect(text).toContain('Second part');
    });
  });

  describe('summarizeTestingEvidenceFromComments', () => {
    it('counts qa passed comments', () => {
      const comments = [
        { body: 'qa passed in uat', created: '2024-01-01T00:00:00Z' },
        { body: 'tested and passed', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.passCount).toBe(2);
      expect(evidence.failCount).toBe(0);
    });

    it('counts qa failed comments', () => {
      const comments = [
        { body: 'qa failed - needs fixing', created: '2024-01-01T00:00:00Z' },
        { body: 'test failed in uat', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.failCount).toBe(2);
      expect(evidence.passCount).toBe(0);
    });

    it('counts qa ready comments', () => {
      const comments = [
        { body: 'ready for qa', created: '2024-01-01T00:00:00Z' },
        { body: 'qa ready to go', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.readyCount).toBe(2);
    });

    it('counts qa in progress comments', () => {
      const comments = [
        { body: 'qa in progress', created: '2024-01-01T00:00:00Z' },
        { body: 'testing in progress', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.inProgressCount).toBe(2);
    });

    it('tracks latest comment timestamp', () => {
      const comments = [
        { body: 'qa passed', created: '2024-01-01T00:00:00Z', updated: '2024-01-01T12:00:00Z' },
        { body: 'more testing', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.latestCommentAt).toBe('2024-01-02T00:00:00Z');
    });

    it('handles empty or null comments', () => {
      const evidence1 = summarizeTestingEvidenceFromComments(undefined);
      expect(evidence1.passCount).toBe(0);

      const evidence2 = summarizeTestingEvidenceFromComments([]);
      expect(evidence2.passCount).toBe(0);
    });

    it('case-insensitive signal matching', () => {
      const comments = [
        { body: 'QA PASSED IN UAT', created: '2024-01-01T00:00:00Z' },
        { body: 'Testing Complete', created: '2024-01-02T00:00:00Z' },
      ];

      const evidence = summarizeTestingEvidenceFromComments(comments);
      expect(evidence.passCount).toBeGreaterThan(0);
      expect(evidence.readyCount).toBeGreaterThan(0);
    });
  });
});
