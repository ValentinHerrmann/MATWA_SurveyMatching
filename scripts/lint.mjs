#!/usr/bin/env node
/**
 * Project-specific lint rules (kept as a tiny dependency-free script instead of ESLint plugins):
 *  1. `{@html ...}` may only appear in web/src/lib/components/Markdown.svelte (sanitised Markdown).
 *  2. No `SELECT *` in server code: queries list their columns so schema changes cannot leak data.
 *  3. Migrations are self-contained: files under server/src/migrations may import only other files
 *     inside that directory (plus the better-sqlite3 types and node:crypto, which is pure computation). App code
 *     changes must never alter how an old migration behaves.
 *  4. Migrations must not use VACUUM, journal_mode changes, or file/network I/O.
 *  5. No `console.log` in server/src (use the structured logger) except in the CLI.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

function walk(dir, exts) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

function report(file, index, text, msg) {
  const line = text.slice(0, index).split('\n').length;
  problems.push(`${relative(root, file)}:${line}  ${msg}`);
}

// 1. {@html}
const markdownComponent = join(root, 'web/src/lib/components/Markdown.svelte');
for (const f of walk(join(root, 'web/src'), ['.svelte'])) {
  if (f === markdownComponent) continue;
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/\{@html\b/g)) report(f, m.index, text, '{@html} is only allowed in Markdown.svelte');
}

// 2. SELECT * and 5. console.log
for (const f of walk(join(root, 'server/src'), ['.ts'])) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/\bSELECT\s+(\w+\.)?\*/gi)) report(f, m.index, text, 'SELECT * is not allowed; list the columns');
  if (!f.endsWith(`${sep}cli.ts`)) {
    for (const m of text.matchAll(/\bconsole\.log\(/g)) report(f, m.index, text, 'use the logger instead of console.log');
  }
}

// 3. + 4. migrations
const migDir = join(root, 'server/src/migrations');
for (const f of walk(migDir, ['.ts'])) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (spec === 'better-sqlite3' && /import\s+type\b/.test(m[0])) continue;
    if (spec === 'node:crypto') continue;
    const inside = spec.startsWith('.') && resolve(dirname(f), spec).startsWith(migDir + sep);
    if (!inside) report(f, m.index, text, `migrations may only import files inside server/src/migrations (found '${spec}')`);
  }
  for (const m of text.matchAll(/\bVACUUM\b|journal_mode|\bnode:fs\b|\bfetch\(/gi)) {
    report(f, m.index, text, `forbidden in migrations: ${m[0]}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\n${problems.length} lint problem(s).`);
  process.exit(1);
}
console.log('lint: ok');
