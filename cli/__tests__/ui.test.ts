import { describe, it, expect, vi } from 'vitest';

// Real chalk without colors: set before ui.ts reads the environment.
vi.hoisted(() => {
  process.env.NO_COLOR = '1';
  process.env.FORCE_COLOR = '0';
});

// The real module, not a copy: a copy kept passing when the code changed.
import {
  box,
  divider,
  badge,
  truncate,
  timeAgo,
} from '../ui.js';

describe('box', () => {
  it('creates a bordered box with content', () => {
    const result = box('Hello World', { width: 30 });
    expect(result).toContain('\u256D'); // top-left corner
    expect(result).toContain('\u256E'); // top-right corner
    expect(result).toContain('\u2570'); // bottom-left corner
    expect(result).toContain('\u256F'); // bottom-right corner
    expect(result).toContain('Hello World');
  });

  it('includes a title when provided', () => {
    const result = box('Content', { title: 'My Title', width: 40 });
    expect(result).toContain('My Title');
    expect(result).toContain('Content');
  });

  it('creates box without title', () => {
    const result = box('No title box', { width: 30 });
    // Should still have top/bottom borders
    const lines = result.split('\n');
    expect(lines[0]).toContain('\u256D');
    expect(lines[lines.length - 1]).toContain('\u256F');
  });

  it('handles multi-line content', () => {
    const result = box('Line 1\nLine 2\nLine 3', { width: 30 });
    expect(result).toContain('Line 1');
    expect(result).toContain('Line 2');
    expect(result).toContain('Line 3');
  });

  it('applies padding', () => {
    const result = box('Padded', { width: 30, padding: 2 });
    const lines = result.split('\n');
    // With padding 2, should have more lines than with padding 0
    const noPadResult = box('Padded', { width: 30, padding: 0 });
    const noPadLines = noPadResult.split('\n');
    expect(lines.length).toBeGreaterThan(noPadLines.length);
  });

  it('handles empty content', () => {
    const result = box('', { width: 20 });
    expect(result).toContain('\u256D');
    expect(result).toContain('\u256F');
  });
});

describe('divider', () => {
  it('creates a simple horizontal line without label', () => {
    const result = divider();
    expect(result).toContain('\u2500');
    expect(result.trim().length).toBeGreaterThan(0);
  });

  it('creates a divider with a centered label', () => {
    const result = divider('Section');
    expect(result).toContain('Section');
    expect(result).toContain('\u2500');
  });

  it('has horizontal lines on both sides of the label', () => {
    const result = divider('Test');
    const parts = result.split('Test');
    // Both sides should have horizontal line characters
    expect(parts[0]).toContain('\u2500');
    expect(parts[1]).toContain('\u2500');
  });

  it('handles empty label same as no label', () => {
    const withEmpty = divider('');
    // Empty string is falsy, so should produce labeled divider with empty content
    // Actually ' ' will still be in the label since labelStr = ` ${label} `
    expect(withEmpty).toContain('\u2500');
  });

  it('handles long labels', () => {
    const result = divider('This is a very long section label');
    expect(result).toContain('This is a very long section label');
  });
});

describe('badge', () => {
  it('creates a badge with text', () => {
    const result = badge('INFO', '#3B82F6');
    expect(result).toContain('INFO');
  });

  it('wraps text in brackets in NO_COLOR mode', () => {
    const result = badge('ERROR', '#EF4444');
    expect(result).toBe('[ERROR]');
  });

  it('works with different colors', () => {
    const result1 = badge('OK', '#22C55E');
    const result2 = badge('FAIL', '#EF4444');
    expect(result1).toContain('OK');
    expect(result2).toContain('FAIL');
  });

  it('handles empty text', () => {
    const result = badge('', '#000000');
    expect(result).toBe('[]');
  });

  it('handles text with spaces', () => {
    const result = badge('In Progress', '#F59E0B');
    expect(result).toBe('[In Progress]');
  });
});

describe('truncate', () => {
  it('returns original text if shorter than maxLen', () => {
    expect(truncate('short', 10)).toBe('short');
  });

  it('returns original text if exactly maxLen', () => {
    expect(truncate('exact', 5)).toBe('exact');
  });

  it('truncates with ellipsis when text exceeds maxLen', () => {
    const result = truncate('This is a very long string', 10);
    expect(result.length).toBe(10);
    expect(result.endsWith('\u2026')).toBe(true);
  });

  it('handles maxLen of 1', () => {
    const result = truncate('Hello', 1);
    expect(result).toBe('\u2026');
  });

  it('handles empty string', () => {
    expect(truncate('', 10)).toBe('');
  });

  it('preserves content up to maxLen - 1 before ellipsis', () => {
    const result = truncate('ABCDEFGHIJ', 5);
    expect(result).toBe('ABCD\u2026');
  });
});

describe('timeAgo', () => {
  it('returns "just now" for recent timestamps (< 5 seconds)', () => {
    const now = new Date();
    expect(timeAgo(now)).toBe('just now');
  });

  it('returns seconds ago for timestamps < 60 seconds', () => {
    const date = new Date(Date.now() - 30 * 1000);
    const result = timeAgo(date);
    expect(result).toMatch(/^\d+s ago$/);
  });

  it('returns minutes ago for timestamps < 60 minutes', () => {
    const date = new Date(Date.now() - 15 * 60 * 1000);
    const result = timeAgo(date);
    expect(result).toMatch(/^\d+m ago$/);
  });

  it('returns hours ago for timestamps < 24 hours', () => {
    const date = new Date(Date.now() - 5 * 60 * 60 * 1000);
    const result = timeAgo(date);
    expect(result).toMatch(/^\d+h ago$/);
  });

  it('returns days ago for timestamps < 30 days', () => {
    const date = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const result = timeAgo(date);
    expect(result).toMatch(/^\d+d ago$/);
  });

  it('returns locale date string for timestamps >= 30 days', () => {
    const date = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const result = timeAgo(date);
    // Should be a date string, not "Xd ago"
    expect(result).not.toMatch(/d ago$/);
  });

  it('handles exact boundary: 5 seconds', () => {
    const date = new Date(Date.now() - 5 * 1000);
    const result = timeAgo(date);
    expect(result).toBe('5s ago');
  });

  it('handles exact boundary: 60 seconds', () => {
    const date = new Date(Date.now() - 60 * 1000);
    const result = timeAgo(date);
    expect(result).toBe('1m ago');
  });

  it('handles exact boundary: 60 minutes', () => {
    const date = new Date(Date.now() - 60 * 60 * 1000);
    const result = timeAgo(date);
    expect(result).toBe('1h ago');
  });
});
