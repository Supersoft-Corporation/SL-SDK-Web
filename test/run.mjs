// Exercise the public tarballs, including exports and declaration files.
// A temporary consumer below the checkout inherits its React and jsdom dev dependencies.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const cwd = mkdtempSync(join(process.cwd(), '.sdk-test-'));
function run(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(Error(args[0] + ' failed')));
  });
}
const npm = process.env.npm_execpath;
try {
  writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}');
  for (const dir of ['..', '../react']) {
    await run(npm, 'pack', dir, '--ignore-scripts', '--silent');
  }
  const archives = readdirSync(cwd).filter(name => name.endsWith('.tgz')).map(name => './' + name);
  await run(npm, 'install', '--offline', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', ...archives);
  const tests = readdirSync('test').filter(file => file.endsWith('.test.mjs'));
  for (const file of [...tests, 'consumer.types.ts']) copyFileSync(join('test', file), join(cwd, file));
  await run('../node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--moduleResolution', 'bundler',
    '--module', 'esnext', '--target', 'es2020', 'consumer.types.ts');
  await run('--test', ...tests);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
