/**
 * Live contract test against the real MATWS service (https://matws.optimalmatching.com).
 * Not part of `pnpm test`; run with `pnpm test:matws`. Detects upstream API/format changes.
 */
import { describe, expect, it } from 'vitest';
import {
  buildInstance,
  encodeInstance,
  extractMatching,
  MATWS_DEFAULT_URL,
  MATWS_PROBLEM_CLASS,
  parseMatching,
  seededShuffle,
} from '@matwa/shared';

const URL_BASE = process.env.MATWS_URL || MATWS_DEFAULT_URL;

async function post(path: string, body: unknown): Promise<any> {
  // MATWS answers 502 intermittently; retry like the browser client (web/src/lib/matws.ts) does.
  let res: Response | undefined;
  for (let attempt = 1; attempt <= 4; attempt++) {
    res = await fetch(URL_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://survey.example.org' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status < 500) break;
    await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
  expect(res!.ok, `${path}: HTTP ${res!.status}`).toBe(true);
  res = res!;
  expect(res.headers.get('access-control-allow-origin')).toBe('https://survey.example.org');
  return res.json();
}

function scenario(nStudents: number, capacities: number[], seed: string) {
  const projects = capacities.map((c, i) => ({ projectId: 100 + i, capacity: c }));
  const students = Array.from({ length: nStudents }, (_, i) => {
    const order = seededShuffle(projects.map((p) => p.projectId), `${seed}-${i}`);
    return { submissionId: 1000 + i, ranking: order.slice(0, Math.max(1, (i % projects.length) + 1)) };
  });
  return { projects, students, built: buildInstance({ students, projects, seed }) };
}

const SCENARIOS: [string, number, number[]][] = [
  ['fewer students than capacity', 5, [3, 3, 2]],
  ['more students than capacity', 9, [2, 1, 1]],
  ['capacity-1 projects', 6, [1, 1, 1, 1, 1, 1]],
  ['single student', 1, [1, 2]],
];

describe.each(SCENARIOS)('MATWS live: %s', (_label, n, caps) => {
  it('accepts the instance and every algorithm returns a valid matching', { timeout: 240_000 }, async () => {
    const { built, students, projects } = scenario(n, caps, `live-${n}-${caps.join('')}`);
    const check = await post('check-file', { problemClass: MATWS_PROBLEM_CLASS, fileContents: encodeInstance(built.text) });
    expect(check.status, check.statusText).toBe('success');
    const algs = Object.keys(check.availableAlgs);
    expect(algs.length).toBeGreaterThan(0);
    const rankings = new Map(students.map((s) => [s.submissionId, s.ranking]));
    const capacity = new Map(projects.map((p) => [p.projectId, p.capacity]));
    for (const alg of algs) {
      const res = await post('run-algorithms', {
        problemClass: MATWS_PROBLEM_CLASS,
        algorithms: alg,
        fileContents: [encodeInstance(built.text)],
      });
      const { text } = extractMatching(res);
      const parsed = parseMatching(text, built.studentMap, built.projectMap);
      expect(parsed.assigned.size + parsed.unmatched.length, alg).toBe(n);
      const load = new Map<number, number>();
      for (const [sid, pid] of parsed.assigned) {
        expect(rankings.get(sid), `${alg}: assigned unranked project`).toContain(pid);
        load.set(pid, (load.get(pid) ?? 0) + 1);
      }
      for (const [pid, l] of load) expect(l, `${alg}: capacity of ${pid}`).toBeLessThanOrEqual(capacity.get(pid)!);
    }
  });
});
