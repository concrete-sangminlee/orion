/** `orion history` records every command line; the secrets in them must not be stored. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { maskSecretArgs } from '../commands/history.js';

const SECRET = 'S3cr3tValue1234567890';

describe('maskSecretArgs', () => {
  it.each([
    [['http', 'GET', 'https://x.io', '-H', `Authorization: Bearer ${SECRET}`, `X-Api-Key: ${SECRET}`]],
    [['http', 'GET', 'https://x.io', `--header=Cookie: a=${SECRET}`]],
    [['http', 'GET', 'https://x.io', `-HAuthorization: ${SECRET}`]],
    [['http', 'POST', 'https://x.io', '--data', `{"pin":"${SECRET}"}`]],
    [['http', 'POST', 'https://x.io', `--data=${SECRET}`]],
    [['http', '--curl', `curl -u me:${SECRET} https://x.io`]],
    [['fetch', `https://me:${SECRET}@x.io/a`]],
    [['fetch', `https://${SECRET}@x.io`]],
    [['fetch', `https://x.io/?page=2&access_token=${SECRET}#x`]],
    [['fetch', `https://x.io/?X-Amz-Signature=${SECRET}`]],
    [['run', `API_KEY=${SECRET} npm test`]],
    [['run', `deploy --password ${SECRET}`]],
    [['run', `curl -H 'X-Thing: ${SECRET}' -d '{"a":"${SECRET}"}' https://x.io`]],
    [['run', `curl -u me:${SECRET} https://x.io`]],
    [['run', `curl -uadmin:${SECRET} http://h/`]],
    [['run', `curl -sSuadmin:${SECRET} http://h/`]],
    [['run', `curl -sSu admin:${SECRET} http://h/`]],
    [['run', `curl -uuu:${SECRET} http://h/`]],
    [['run', `curl -u"me:my ${SECRET}" http://h/`]],
    [['run', `curl -u'me:my ${SECRET}' http://h/`]],
    [['run', `curl -ume:"my ${SECRET}" http://h/`]],
    [['run', `curl -dfoo=${SECRET} http://h/`]],
    [['run', `curl -dfoo="a ${SECRET}" http://h/`]],
    [['run', `curl -d@${SECRET} http://h/`]],
    [['run', `curl -H"X: ${SECRET}" http://h/`]],
    [['ask', `why is {"password": "${SECRET}"} refused?`]],
    [['ask', `what is sk-ant-${SECRET}`]],
  ])('masks %j', (args) => {
    const masked = maskSecretArgs(args);
    expect(JSON.stringify(masked)).not.toContain(SECRET);
    expect(masked).toHaveLength(args.length);
    expect(maskSecretArgs(masked)).toEqual(masked);
  });

  it('keeps what identifies the command', () => {
    expect(maskSecretArgs(['http', 'GET', 'https://me:pw@x.io/a?page=2&token=abc', '-H', 'Accept: text/html']))
      .toEqual(['http', 'GET', 'https://***@x.io/a?page=2&token=***', '-H', 'Accept: ***']);
    expect(maskSecretArgs(['run', 'curl -XPOST -uadmin:pw -d@file http://h/a?b=c -o out']))
      .toEqual(['run', 'curl -XPOST -u*** -d*** http://h/a?b=c -o out']);
    expect(maskSecretArgs(['run', 'wget -nu http://h/a --depth 3'])).toEqual(['run', 'wget -nu http://h/a --depth 3']);
    const plain = ['fix', 'src/a.ts', '--auto', '--max-iterations', '5'];
    expect(maskSecretArgs(plain)).toEqual(plain);
    const text = ['search', 'a=b keyword=x design=1 https://x.io/@scope/pkg'];
    expect(maskSecretArgs(text)).toEqual(text);
  });
});

describe('recordCommand', () => {
  let home: string;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-hist-')); });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('masks new and old entries and makes an existing file private', async () => {
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.resetModules(); // the path is resolved when the module loads
    const { recordCommand } = await import('../commands/history.js');
    const file = path.join(home, '.orion', 'command-history.json');
    fs.mkdirSync(path.dirname(file));
    const old = { timestamp: 't', command: 'http', args: ['http', 'GET', 'u', '-H', `X: ${SECRET}`], exitCode: 0 };
    fs.writeFileSync(file, JSON.stringify([old, { command: 'broken' }]), { mode: 0o644 });

    recordCommand('fetch', ['fetch', `https://x.io?key=${SECRET}`], 0);

    const text = fs.readFileSync(file, 'utf-8');
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toHaveLength(3);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
