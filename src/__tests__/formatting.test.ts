import { describe, expect, it } from 'vitest';
import { extractTicketKeys, pluralize, scoreLabel, truncate } from '../core/formatting.js';

describe('truncate', () => {
  it('returns the original string when under the limit', () => {
    expect(truncate('hello', 10)).toBe('hello');
  });

  it('truncates and appends ellipsis when over the limit', () => {
    const result = truncate('hello world', 8);
    expect(result.length).toBe(8);
    expect(result.endsWith('…')).toBe(true);
  });

  it('returns the original string when exactly at the limit', () => {
    expect(truncate('hello', 5)).toBe('hello');
  });
});

describe('pluralize', () => {
  it('returns singular for count 1', () => {
    expect(pluralize(1, 'item')).toBe('item');
  });

  it('returns plural for count 0', () => {
    expect(pluralize(0, 'item')).toBe('items');
  });

  it('returns plural for count > 1', () => {
    expect(pluralize(3, 'item')).toBe('items');
  });

  it('uses the custom plural form when provided', () => {
    expect(pluralize(2, 'story', 'stories')).toBe('stories');
  });
});

describe('scoreLabel', () => {
  it('returns Ready for score >= 85', () => {
    expect(scoreLabel(85)).toBe('Ready');
    expect(scoreLabel(100)).toBe('Ready');
  });

  it('returns Conditional for score 65-84', () => {
    expect(scoreLabel(65)).toBe('Conditional');
    expect(scoreLabel(84)).toBe('Conditional');
  });

  it('returns At risk for score < 65', () => {
    expect(scoreLabel(64)).toBe('At risk');
    expect(scoreLabel(0)).toBe('At risk');
  });
});

describe('extractTicketKeys', () => {
  it('extracts Jira-style ticket keys', () => {
    expect(extractTicketKeys(['fix JB-123 and JB-456'])).toEqual(['JB-123', 'JB-456']);
  });

  it('handles multi-letter project prefixes', () => {
    expect(extractTicketKeys(['JBHIFI-99 was completed'])).toEqual(['JBHIFI-99']);
  });

  it('deduplicates repeated keys', () => {
    expect(extractTicketKeys(['JB-1 and JB-1 again'])).toEqual(['JB-1']);
  });

  it('returns empty for strings with no ticket keys', () => {
    expect(extractTicketKeys(['no tickets here'])).toEqual([]);
  });

  it('extracts across multiple strings', () => {
    expect(extractTicketKeys(['JB-1', 'JB-2', 'nothing'])).toEqual(['JB-1', 'JB-2']);
  });
});
