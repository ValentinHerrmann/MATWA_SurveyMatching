/**
 * Runs every MATWA algorithm on the demo survey's rankings (src/demo/content.ts) and stores the results in
 * src/demo/matwa.json, from which the demo survey is seeded without calling MATWA at startup.
 * Run after changing the demo's options, capacities or rankings: `pnpm --filter ./server run demo:matwa`.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildInstance, encodeInstance, extractMatching, MATWS_DEFAULT_URL, MATWS_PROBLEM_CLASS, parseMatching, rankProfile } from '@matwa/shared';
import { DEMO_ALGORITHMS, DEMO_MANUAL_BASE, DEMO_OPTIONS, DEMO_STUDENTS, demoInstanceInput } from '../src/demo/content';
import type { DemoMatwaFixture } from '../src/demo/seed';

const BASE = process.env.MATWS_URL || MATWS_DEFAULT_URL;

async function post(path: string, body: unknown): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(new URL(path, BASE), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    if (attempt >= 4 || res.status < 500) throw new Error(`${path}: HTTP ${res.status}`);
    await new Promise((r) => setTimeout(r, 2000 * attempt));
  }
}

const input = demoInstanceInput();
const built = buildInstance(input);
const rankings = new Map(input.students.map((s) => [s.submissionId, s.ranking]));
const check = (await post('check-file', { problemClass: MATWS_PROBLEM_CLASS, fileContents: encodeInstance(built.text) })) as {
  status: string;
  availableAlgs: Record<string, string>;
};
if (check.status !== 'success') throw new Error('MATWA rejected the instance');
for (const a of DEMO_ALGORITHMS) if (!(a in check.availableAlgs)) throw new Error(`MATWA no longer offers ${a}`);

const results: DemoMatwaFixture['results'] = [];
const assignmentsOf = new Map<string, Map<number, number>>();
for (const algorithm of DEMO_ALGORITHMS) {
  const raw = await post('run-algorithms', { problemClass: MATWS_PROBLEM_CLASS, algorithms: algorithm, fileContents: [encodeInstance(built.text)] });
  const { text, stats } = extractMatching(raw);
  const parsed = parseMatching(text, built.studentMap, built.projectMap);
  assignmentsOf.set(algorithm, parsed.assigned);
  const profile = rankProfile(
    Object.values(built.studentMap).map((sid) => ({ submissionId: sid, projectId: parsed.assigned.get(sid) ?? null })),
    rankings,
  );
  console.log(algorithm.padEnd(36), JSON.stringify(profile.profile), 'unmatched', profile.unmatched, 'avg', profile.averageRank?.toFixed(3));
  results.push({ algorithm, text, stats });
}

// The teacher's adjustment: get the worst-off student of the base result a better place, moving at most one other
// student to a free place they also ranked.
const base = new Map(assignmentsOf.get(DEMO_MANUAL_BASE)!);
const caps = new Map(input.projects.map((p) => [p.projectId, p.capacity]));
// Finite penalties keep the scores comparable when someone is unmatched or placed on an option they did not rank.
const UNRANKED = 50;
const UNMATCHED = 100;
const rankOf = (sid: number, pid: number | undefined) => {
  if (pid === undefined) return UNMATCHED;
  const i = rankings.get(sid)!.indexOf(pid);
  return i < 0 ? UNRANKED : i + 1;
};
const load = (a: Map<number, number>) => {
  const m = new Map<number, number>();
  for (const p of a.values()) m.set(p, (m.get(p) ?? 0) + 1);
  return m;
};
const worst = [...base.keys()].sort((a, b) => rankOf(b, base.get(b)) - rankOf(a, base.get(a)))[0]!;
let best: { moves: [number, number][]; score: number } | null = null;
for (const target of rankings.get(worst)!) {
  if (rankOf(worst, target) >= rankOf(worst, base.get(worst))) continue;
  const tryMoves = (moves: [number, number][]) => {
    const next = new Map(base);
    for (const [s, p] of moves) next.set(s, p);
    const l = load(next);
    if ([...l].some(([p, n]) => n > caps.get(p)!)) return;
    const ranks = [...next].map(([s, p]) => rankOf(s, p));
    const score = Math.max(...ranks) * 1000 + ranks.reduce((a, b) => a + b, 0);
    if (!best || score < best.score) best = { moves, score };
  };
  tryMoves([[worst, target]]);
  for (const [other, p] of base) {
    if (p !== target || other === worst) continue;
    for (const alt of rankings.get(other)!) if (alt !== target) tryMoves([[worst, target], [other, alt]]);
  }
}
if (!best) throw new Error('No adjustment found');
const active = DEMO_OPTIONS.filter((o) => !o.withdrawn);
const manual = (best as { moves: [number, number][] }).moves.map(([sid, pid]) => ({ name: DEMO_STUDENTS[sid - 1]!.name, option: active[pid - 1]!.key }));
console.log('manual adjustment', manual);

const fixture: DemoMatwaFixture = { instanceText: built.text, results, manual };
writeFileSync(resolve(import.meta.dirname, '../src/demo/matwa.json'), JSON.stringify(fixture, null, 2) + '\n');
