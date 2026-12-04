import type { AllocationDto } from '@matwa/shared';

/**
 * What an allocation optimises, in plain words. Teachers compare alternatives by what they are good at, not by a
 * database id; the MATWA algorithm name is shown as a muted detail for those who know it.
 */
export type AllocationKind = 'mostFirst' | 'generous' | 'average' | 'lottery' | 'manual' | 'pasted' | 'other';

export function allocationKind(a: Pick<AllocationDto, 'source' | 'algorithm'>): AllocationKind {
  if (a.source === 'manual') return 'manual';
  // A pasted matching may have been edited by hand, so its name says nothing about what it optimises.
  if (a.source === 'paste') return 'pasted';
  const alg = a.algorithm.toLowerCase();
  if (alg.startsWith('greedy')) return 'mostFirst';
  if (alg.startsWith('generous')) return 'generous';
  if (alg.startsWith('cost')) return 'average';
  if (alg.startsWith('stable')) return 'lottery';
  return 'other';
}

function sameAssignments(a: AllocationDto, b: AllocationDto): boolean {
  if (a.assignments.length !== b.assignments.length) return false;
  const m = new Map(a.assignments.map((x) => [x.submissionId, x.projectId]));
  return b.assignments.every((x) => m.has(x.submissionId) && m.get(x.submissionId) === x.projectId);
}

export interface AllocationLabel {
  kind: AllocationKind;
  /** 1, 2, … when several allocations share a name (oldest first), otherwise null. */
  n: number | null;
  /** An older allocation with exactly the same assignments, if any. */
  sameAs: AllocationDto | null;
}

/** Labels for a survey's allocations, keyed by id. */
export function allocationLabels(all: AllocationDto[]): Map<number, AllocationLabel> {
  const byId = all.slice().sort((x, y) => x.id - y.id);
  // Allocations of an unknown kind are shown under their algorithm name, so they are numbered per name.
  const group = (a: AllocationDto) => (allocationKind(a) === 'other' ? `other:${a.algorithm}` : allocationKind(a));
  const total = new Map<string, number>();
  for (const a of byId) total.set(group(a), (total.get(group(a)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = new Map<number, AllocationLabel>();
  byId.forEach((a, i) => {
    const g = group(a);
    const n = (seen.get(g) ?? 0) + 1;
    seen.set(g, n);
    const sameAs = a.stale ? null : (byId.slice(0, i).find((b) => !b.stale && b.instanceHash === a.instanceHash && sameAssignments(a, b)) ?? null);
    out.set(a.id, { kind: allocationKind(a), n: (total.get(g) ?? 0) > 1 ? n : null, sameAs });
  });
  return out;
}

/** The display name of an allocation, e.g. "Most first choices (2)". `t` translates `alloc.kind.*`. */
export function allocationName(a: AllocationDto, labels: Map<number, AllocationLabel>, t: (key: `alloc.kind.${AllocationKind}`) => string): string {
  const l = labels.get(a.id);
  if (!l) return a.algorithm || t('alloc.kind.other');
  const base = l.kind === 'other' ? a.algorithm || t('alloc.kind.other') : t(`alloc.kind.${l.kind}`);
  return l.n ? `${base} (${l.n})` : base;
}
