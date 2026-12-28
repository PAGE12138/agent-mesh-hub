import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerGitRoutes } from '../dist/routes/git-routes.js';
import { isGitWorkingTree } from '../dist/ssh/git-worktree.js';

test('repository probe only accepts working trees, including nested paths and unborn branches', async context => {
  const home = mkdtempSync(join(tmpdir(), 'ovis-git-'));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, "team's project");
  const env = { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: home };
  execFileSync('git', ['init', '--quiet', repo], { env });
  mkdirSync(join(repo, 'src'));
  const connection = {
    async exec(command) {
      assert.doesNotMatch(command, /[\r\n]|\b(status|diff|list)\b/);
      const { stdout, status } = spawnSync('sh', ['-c', command], { env, encoding: 'utf8' });
      return { code: status, stdout };
    },
  };
  const app = Fastify();
  context.after(() => app.close());
  registerGitRoutes(app, { getNode: () => ({ tags: [] }) }, { get: () => connection });
  for (const [cwd, expected] of [
    ['~', false], ['~/missing', false], [repo, true], ["~/team's project/src", true], [join(repo, '.git'), false],
  ]) {
    const response = await app.inject({ url: '/api/nodes/test/git/repository', query: { cwd } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { isGitRepo: expected }, cwd);
  }
});

test('Windows check preserves literal paths and never accepts failed commands', async () => {
  const connection = {
    async exec(command) {
      const script = Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');
      assert.ok(script.includes("$req = 'C:\\team''s project'"));
      assert.ok(script.includes('git -C $target rev-parse --is-inside-work-tree'));
      return { code: 1, stdout: 'true\r\n' };
    },
  };
  assert.equal(await isGitWorkingTree({ tags: ['windows'] }, connection, "C:\\team's project"), false);
});
