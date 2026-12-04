import type { AllocationDto } from '@matwa/shared';

/**
 * What an allocation optimises, in plain words. Teachers compare alternatives by what they are good at, not by a
 * database id; the MATWA algorithm name is shown as a muted detail for those who know it.
 */
export type AllocationKind = 'mostFirst' | 'generous' | 'average' | 'lottery' | 'manual' | 'pasted' | 'other';

export function allocationKind(a: Pick<AllocationDto, 'source' | 'algorithm'>): AllocationKind {
  if (a.source === 'manual') return 'manual';
  const alg = a.algorithm.toLowerCase();
  if (alg.startsWith('greedy')) return 'mostFirst';
  if (alg.startsWith('generous')) return 'generous';
  if (alg.startsWith('cost')) return 'average';
  if (alg.startsWith('stable')) return 'lottery';
  return a.source === 'paste' ? 'pasted' : 'other';
}

function sameAssignments(a: AllocationDto, b: AllocationDto): boolean {
  if (a.assignments.length !== b.assignments.length) return false;
  const m = new Map(a.assignments.map((x) => [x.submissionId, x.projectId]));
  return b.assignments.every((x) => m.has(x.submissionId) && m.get(x.submissionId) === x.projectId);
}

export interface AllocationLabel {
  kind: AllocationKind;
  /** 1, 2, … when several allocations share a kind (oldest first), otherwise null. */
  n: number | null;
  /** An older allocation with exactly the same assignments, if any. */
  sameAs: AllocationDto | null;
}

/** Labels for a survey's allocations, keyed by id. */
export function allocationLabels(all: AllocationDto[]): Map<number, AllocationLabel> {
  const byId = all.slice().sort((x, y) => x.id - y.id);
  const total = new Map<AllocationKind, number>();
  for (const a of byId) total.set(allocationKind(a), (total.get(allocationKind(a)) ?? 0) + 1);
  const seen = new Map<AllocationKind, number>();
  const out = new Map<number, AllocationLabel>();
  byId.forEach((a, i) => {
    const kind = allocationKind(a);
    const n = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, n);
    const sameAs = a.stale ? null : (byId.slice(0, i).find((b) => !b.stale && b.instanceHash === a.instanceHash && sameAssignments(a, b)) ?? null);
    out.set(a.id, { kind, n: (total.get(kind) ?? 0) > 1 ? n : null, sameAs });
  });
  return out;
}
