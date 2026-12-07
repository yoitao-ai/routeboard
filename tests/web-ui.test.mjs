// Root-level checks for the React dispatch console in web/. Its behavior is tested by Vitest inside web/
// (cd web && npm test); these checks keep the backend zero-dependency and the frontend boundaries intact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

function sources(dir) {
  return readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]);
}

test('the backend stays zero-dependency while the UI dependencies live in web/', () => {
  const root = JSON.parse(read('package.json'));
  assert.equal(root.dependencies, undefined);
  assert.equal(root.devDependencies, undefined);
  assert.equal(existsSync(new URL('../node_modules', import.meta.url)), false);
  const web = JSON.parse(read('web/package.json'));
  for (const name of ['react', 'react-dom']) assert.ok(web.dependencies[name], name);
  for (const name of ['vite', '@vitejs/plugin-react', 'tailwindcss', '@tailwindcss/vite', 'typescript', 'vitest']) assert.ok(web.devDependencies[name], name);
  for (const script of ['dev', 'build', 'typecheck', 'test']) assert.ok(web.scripts[script], script);
  const ignored = read('.gitignore').split('\n');
  for (const path of ['web/node_modules/', 'web/dist/']) assert.ok(ignored.includes(path), path);
});

test('the Vite entry page loads one module and no inline script or style', () => {
  const html = read('web/index.html');
  assert.match(html, /<title>Routeboard<\/title>/);
  assert.match(html, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
  assert.doesNotMatch(html, /<style|style=|<script>/, 'the strict CSP forbids inline styles and scripts');
});

test('UI sources reuse the backend contract and never inject raw HTML', () => {
  const files = sources('web/src');
  assert.ok(files.some(file => file.endsWith('.tsx')));
  for (const file of files) assert.doesNotMatch(read(file), /dangerouslySetInnerHTML|innerHTML/, file);
  assert.match(read('web/src/lib/types.ts'), /from '\.\.\/\.\.\/\.\.\/shared\/optimizer-contract\.d\.ts'/);
});
