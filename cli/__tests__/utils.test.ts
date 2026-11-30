import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

// The real utils.ts functions, not copies (readConfig/writeConfig are
// covered in config.test.ts against a temporary home directory).
vi.hoisted(() => {
  process.env.NO_COLOR = '1';
  process.env.FORCE_COLOR = '0';
});

import { detectLanguage, formatDiff, getCurrentDirectoryContext, isGitRepo, maskApiKey } from '../utils.js';

describe('detectLanguage', () => {
  it('returns typescript for .ts files', () => {
    expect(detectLanguage('src/index.ts')).toBe('typescript');
  });

  it('returns typescript for .tsx files', () => {
    expect(detectLanguage('App.tsx')).toBe('typescript');
  });

  it('returns javascript for .js files', () => {
    expect(detectLanguage('server.js')).toBe('javascript');
  });

  it('returns javascript for .jsx files', () => {
    expect(detectLanguage('Component.jsx')).toBe('javascript');
  });

  it('returns python for .py files', () => {
    expect(detectLanguage('main.py')).toBe('python');
  });

  it('returns rust for .rs files', () => {
    expect(detectLanguage('lib.rs')).toBe('rust');
  });

  it('returns go for .go files', () => {
    expect(detectLanguage('main.go')).toBe('go');
  });

  it('returns bash for .sh files', () => {
    expect(detectLanguage('deploy.sh')).toBe('bash');
  });

  it('returns dockerfile for Dockerfile', () => {
    expect(detectLanguage('Dockerfile')).toBe('dockerfile');
  });

  it('returns makefile for Makefile', () => {
    expect(detectLanguage('Makefile')).toBe('makefile');
  });

  it('returns gitignore for .gitignore', () => {
    expect(detectLanguage('.gitignore')).toBe('gitignore');
  });

  it('returns text for unknown extensions', () => {
    expect(detectLanguage('data.xyz')).toBe('text');
  });

  it('handles nested paths correctly', () => {
    expect(detectLanguage('src/components/Button.tsx')).toBe('typescript');
  });

  it('returns json for .json files', () => {
    expect(detectLanguage('package.json')).toBe('json');
  });

  it('returns yaml for .yml files', () => {
    expect(detectLanguage('config.yml')).toBe('yaml');
  });

  it('returns css for .css files', () => {
    expect(detectLanguage('styles.css')).toBe('css');
  });

  it('returns html for .html files', () => {
    expect(detectLanguage('index.html')).toBe('html');
  });
});

describe('maskApiKey', () => {
  it('masks a normal API key showing first 4 and last 4 characters', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-1****cdef');
  });

  it('returns **** for short keys (< 8 chars)', () => {
    expect(maskApiKey('short')).toBe('****');
  });

  it('returns **** for empty string', () => {
    expect(maskApiKey('')).toBe('****');
  });

  it('handles exactly 8 character key', () => {
    const result = maskApiKey('12345678');
    expect(result).toBe('1234****5678');
  });

  it('masks long API keys correctly', () => {
    const key = 'sk-ant-api03-verylongkeyhere1234567890abcdefghijklmnop';
    const result = maskApiKey(key);
    expect(result.startsWith('sk-a')).toBe(true);
    expect(result.endsWith('mnop')).toBe(true);
    expect(result).toContain('****');
  });

  it('returns **** for undefined-like empty key', () => {
    expect(maskApiKey('')).toBe('****');
  });
});

describe('formatDiff', () => {
  it('shows no changes for identical content', () => {
    const result = formatDiff('hello\nworld', 'hello\nworld');
    // Unchanged lines are indented to line up with "- " and "+ " lines.
    expect(result).toBe('    hello\n    world');
  });

  it('shows additions for new lines', () => {
    const result = formatDiff('line1', 'line1\nline2');
    expect(result).toContain('+ line2');
  });

  it('shows removals for deleted lines', () => {
    const result = formatDiff('line1\nline2', 'line1');
    expect(result).toContain('- line2');
  });

  it('shows both removal and addition for changed lines', () => {
    const result = formatDiff('old text', 'new text');
    expect(result).toContain('- old text');
    expect(result).toContain('+ new text');
  });

  it('handles empty original', () => {
    const result = formatDiff('', 'new content');
    // empty string split produces [''], which differs from ['new content']
    expect(result).toContain('+ new content');
  });

  it('handles multi-line changes', () => {
    const orig = 'line1\nline2\nline3';
    const mod = 'line1\nchanged\nline3';
    const result = formatDiff(orig, mod);
    expect(result).toContain('  line1');
    expect(result).toContain('- line2');
    expect(result).toContain('+ changed');
    expect(result).toContain('  line3');
  });
});

describe('isGitRepo', () => {
  it('detects the current project as a git repo', () => {
    expect(isGitRepo()).toBe(true);
  });

  it('is false outside a repository', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-not-git-'));
    const cwd = process.cwd();
    try {
      process.chdir(dir);
      expect(isGitRepo()).toBe(false);
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('getCurrentDirectoryContext', () => {
  it('names the current directory and the project', () => {
    const context = getCurrentDirectoryContext();
    expect(context).toContain(process.cwd());
    expect(context).toContain(`Project: ${path.basename(process.cwd())}`);
    expect(context.split('\n').filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });
});
