/**
 * MATWA / MATWS helpers for the Student-Project Allocation (SPA) problem class.
 *
 * Instance format (verified against https://matws.optimalmatching.com):
 *   header:         "<nStudents> <nProjects> <nLecturers>"
 *   student lines:  "<i>: <p1> <p2> ..."            (ranked projects, unlisted = unacceptable)
 *   lecturer lines: "<l>: <capacity>: <students>"   (ties in round brackets)
 *   project lines:  "<p>: <capacity>: <lecturer>"
 *
 * This app always uses exactly one lecturer whose capacity equals the sum of all project capacities.
 * The lecturer's preference list is the STRICT order 1..n of the (seeded-randomly permuted) student
 * numbers, i.e. a lottery tie-break. A bracketed tie "(1 2 … n)" would be the literal model, but MATWS'
 * Stable algorithms crash on it (NumberFormatException, verified live); the 1-sided algorithms ignore
 * lecturer preferences entirely, so the strict lottery order changes nothing for them.
 */

export const MATWS_DEFAULT_URL = 'https://matws.optimalmatching.com/';
export const MATWS_PROBLEM_CLASS = 'SPA';

export interface InstanceStudent {
  /** Internal submission id (stable DB id). */
  submissionId: number;
  /** Ranked internal project ids, best first. */
  ranking: number[];
}

export interface InstanceProject {
  /** Internal project id. */
  projectId: number;
  capacity: number;
}

export interface BuildInstanceInput {
  /** All submissions considered for matching (any order; sorted internally). */
  students: InstanceStudent[];
  /** Active projects in display (position) order. */
  projects: InstanceProject[];
  /** Seed for the deterministic student permutation. */
  seed: string;
}

export type ExclusionReason = 'no_valid_preferences';

export interface BuiltInstance {
  text: string;
  seed: string;
  /** MATWA student id (1-based) -> submission id */
  studentMap: Record<number, number>;
  /** MATWA project id (1-based) -> project id */
  projectMap: Record<number, number>;
  excluded: { submissionId: number; reason: ExclusionReason }[];
  totalCapacity: number;
  warnings: InstanceWarning[];
  /**
   * The data the instance encodes, in MATWA order: [submissionId, ranked internal project ids][] and
   * [projectId, capacity][]. The staleness hash is computed over this, NOT over `text`, so a change to the
   * text encoding (as happened with lecturer ties) never invalidates allocations stored by older versions.
   */
  semantic: { students: [number, number[]][]; projects: [number, number][] };
}

export type InstanceWarning =
  | { code: 'capacity_below_students'; students: number; capacity: number }
  | { code: 'excluded_students'; count: number };

export class InstanceError extends Error {
  constructor(
    public readonly code: 'no_projects' | 'no_students' | 'invalid_capacity',
    message: string,
  ) {
    super(message);
    this.name = 'InstanceError';
  }
}

// ---------------------------------------------------------------------------------------------
// Deterministic PRNG (xmur3 string hash + mulberry32). Must never change: stored allocations
// reference a seed and are re-validated by rebuilding the instance with that seed.
// ---------------------------------------------------------------------------------------------

function xmur3(str: string): () => number {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}

function mulberry32(a: number): () => number {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle with a seeded PRNG. Returns a new array. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const rand = mulberry32(xmur3(seed)());
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/** Build a MATWA SPA instance. Pure and deterministic for a given input. */
export function buildInstance(input: BuildInstanceInput): BuiltInstance {
  if (input.projects.length === 0) throw new InstanceError('no_projects', 'No active projects');
  for (const p of input.projects) {
    if (!Number.isInteger(p.capacity) || p.capacity < 1) {
      throw new InstanceError('invalid_capacity', `Invalid capacity for project ${p.projectId}`);
    }
  }

  const projectMap: Record<number, number> = {};
  const projectToMatwa = new Map<number, number>();
  input.projects.forEach((p, idx) => {
    projectMap[idx + 1] = p.projectId;
    projectToMatwa.set(p.projectId, idx + 1);
  });

  const excluded: BuiltInstance['excluded'] = [];
  const usable: { submissionId: number; prefs: number[] }[] = [];
  const sorted = input.students.slice().sort((a, b) => a.submissionId - b.submissionId);
  for (const s of sorted) {
    const seen = new Set<number>();
    const prefs: number[] = [];
    for (const pid of s.ranking) {
      const m = projectToMatwa.get(pid);
      if (m !== undefined && !seen.has(m)) {
        seen.add(m);
        prefs.push(m);
      }
    }
    if (prefs.length === 0) excluded.push({ submissionId: s.submissionId, reason: 'no_valid_preferences' });
    else usable.push({ submissionId: s.submissionId, prefs });
  }
  if (usable.length === 0) throw new InstanceError('no_students', 'No students with valid preferences');

  const order = seededShuffle(usable, input.seed);
  const studentMap: Record<number, number> = {};
  order.forEach((s, idx) => {
    studentMap[idx + 1] = s.submissionId;
  });

  const totalCapacity = input.projects.reduce((acc, p) => acc + p.capacity, 0);
  const n = order.length;
  const m = input.projects.length;
  const lines: string[] = [`${n} ${m} 1`];
  order.forEach((s, idx) => lines.push(`${idx + 1}: ${s.prefs.join(' ')}`));
  const all = Array.from({ length: n }, (_, i) => String(i + 1)).join(' ');
  lines.push(`1: ${totalCapacity}: ${all}`);
  input.projects.forEach((p, idx) => lines.push(`${idx + 1}: ${p.capacity}: 1`));

  const warnings: InstanceWarning[] = [];
  if (totalCapacity < n) warnings.push({ code: 'capacity_below_students', students: n, capacity: totalCapacity });
  if (excluded.length > 0) warnings.push({ code: 'excluded_students', count: excluded.length });

  return {
    text: lines.join('\n') + '\n',
    seed: input.seed,
    studentMap,
    projectMap,
    excluded,
    totalCapacity,
    warnings,
    semantic: {
      students: order.map((s) => [s.submissionId, s.prefs.map((mp) => projectMap[mp]!)] as [number, number[]]),
      projects: input.projects.map((p) => [p.projectId, p.capacity] as [number, number]),
    },
  };
}

/**
 * Canonical string that the instance hash is computed over. FROZEN FORMAT: changing it marks every stored
 * allocation as stale after an upgrade. It covers the seed and the encoded data (MATWA order of students and
 * projects, each student's ranking, capacities) but deliberately not the instance text encoding.
 */
export function instanceHashMaterial(inst: Pick<BuiltInstance, 'seed' | 'semantic'>): string {
  const students = inst.semantic.students.map(([sid, prefs]) => `${sid}>${prefs.join('.')}`).join(',');
  const projects = inst.semantic.projects.map(([pid, cap]) => `${pid}*${cap}`).join(',');
  return `data-v1\n${inst.seed}\nS:${students}\nP:${projects}`;
}

// ---------------------------------------------------------------------------------------------
// Result parsing
// ---------------------------------------------------------------------------------------------

export class ParseError extends Error {
  constructor(
    public readonly code: 'duplicate_student' | 'unknown_student' | 'unknown_project' | 'no_matching' | 'bad_response',
    message: string,
  ) {
    super(message);
    this.name = 'ParseError';
  }
}

export interface ParsedMatching {
  /** submissionId -> projectId (only matched students) */
  assigned: Map<number, number>;
  /** submission ids present in the instance but not matched */
  unmatched: number[];
  matchedLines: number;
  ignoredLines: number;
}

const MATCH_LINE = /^\s*Student\s+(\d+)\s+matched\s+with\s+project\s+(\d+)/i;

/** Parse MATWA "Matching" text (e.g. "Student 1 matched with project 3, supervised by Lecturer 1"). */
export function parseMatching(
  text: string,
  studentMap: Record<number, number>,
  projectMap: Record<number, number>,
): ParsedMatching {
  const assigned = new Map<number, number>();
  const seenMatwa = new Set<number>();
  let matchedLines = 0;
  let ignoredLines = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '') continue;
    const mm = MATCH_LINE.exec(line);
    if (!mm) {
      ignoredLines++;
      continue;
    }
    const sMatwa = Number(mm[1]);
    const pMatwa = Number(mm[2]);
    if (seenMatwa.has(sMatwa)) throw new ParseError('duplicate_student', `Student ${sMatwa} matched twice`);
    seenMatwa.add(sMatwa);
    const sub = studentMap[sMatwa];
    if (sub === undefined) throw new ParseError('unknown_student', `Unknown student ${sMatwa}`);
    const proj = projectMap[pMatwa];
    if (proj === undefined) throw new ParseError('unknown_project', `Unknown project ${pMatwa}`);
    assigned.set(sub, proj);
    matchedLines++;
  }
  const unmatched = Object.values(studentMap).filter((sid) => !assigned.has(sid));
  return { assigned, unmatched, matchedLines, ignoredLines };
}

/** Shape of one MATWS /run-algorithms response element (only what we rely on). */
export interface MatwsRunResult {
  status: string;
  algorithm?: string;
  description?: string | null;
  numberOfMatchings?: number;
  matchings?: {
    matchingNumber?: number;
    statsToDisplay?: Record<string, string>;
    statsToExpand?: Record<string, string>;
  }[];
}

/** Extract the matching text and display stats of the first matching in a MATWS response. */
export function extractMatching(response: unknown): { text: string; stats: Record<string, string>; algorithm: string } {
  const arr = Array.isArray(response) ? response : [response];
  const first = arr[0] as MatwsRunResult | undefined;
  if (!first || typeof first !== 'object') throw new ParseError('bad_response', 'Empty response');
  if (first.status === 'failure') throw new ParseError('bad_response', first.description ?? 'Algorithm failed');
  const m = first.matchings?.[0];
  if (!m) throw new ParseError('no_matching', 'No matching returned');
  const text = m.statsToExpand?.['Matching'];
  if (typeof text !== 'string') throw new ParseError('no_matching', 'Matching text missing');
  const stats: Record<string, string> = {};
  for (const [k, v] of Object.entries(m.statsToDisplay ?? {})) if (typeof v === 'string') stats[k] = v;
  return { text, stats, algorithm: first.algorithm ?? '' };
}

// ---------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------

export interface RankProfile {
  /** profile[i] = number of students assigned their (i+1)-th choice */
  profile: number[];
  matched: number;
  unmatched: number;
  /** assigned to a project they did not rank */
  unranked: number;
  /** average rank among students assigned a ranked project (1 = best), null if none */
  averageRank: number | null;
}

export function rankProfile(
  assignments: { submissionId: number; projectId: number | null }[],
  rankings: Map<number, number[]>,
): RankProfile {
  const profile: number[] = [];
  let matched = 0;
  let unmatched = 0;
  let unranked = 0;
  let sum = 0;
  let ranked = 0;
  for (const a of assignments) {
    if (a.projectId === null) {
      unmatched++;
      continue;
    }
    matched++;
    const r = rankings.get(a.submissionId) ?? [];
    const idx = r.indexOf(a.projectId);
    if (idx < 0) {
      unranked++;
      continue;
    }
    while (profile.length <= idx) profile.push(0);
    profile[idx] = (profile[idx] ?? 0) + 1;
    sum += idx + 1;
    ranked++;
  }
  return { profile, matched, unmatched, unranked, averageRank: ranked ? sum / ranked : null };
}

/** encodeURI exactly as MATWA's frontend does before sending fileContents. */
export function encodeInstance(text: string): string {
  return encodeURI(text);
}
