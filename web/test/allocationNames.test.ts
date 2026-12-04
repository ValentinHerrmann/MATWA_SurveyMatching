import { describe, expect, it } from 'vitest';
import type { AllocationDto } from '@matwa/shared';
import { allocationKind, allocationLabels, allocationName } from '../src/lib/allocationNames';

let nextId = 1;
function alloc(over: Partial<AllocationDto>): AllocationDto {
  return {
    id: nextId++,
    parentId: null,
    algorithm: 'Greedy (1-sided preferences)',
    source: 'matws',
    label: null,
    seed: 's',
    instanceHash: 'h',
    stats: { matched: 2, unmatched: 0, unranked: 0, profile: [2], averageRank: 1 } as AllocationDto['stats'],
    assignments: [{ submissionId: 1, projectId: 1 }, { submissionId: 2, projectId: 2 }],
    createdAt: 0,
    stale: false,
    published: false,
    ...over,
  };
}
const t = (k: string) => k.replace('alloc.kind.', '');

describe('allocation names', () => {
  it('names MATWA results by what they optimise, and pasted or manual ones by their origin', () => {
    expect(allocationKind(alloc({}))).toBe('mostFirst');
    expect(allocationKind(alloc({ algorithm: 'Stable (Student Optimal)' }))).toBe('lottery');
    expect(allocationKind(alloc({ source: 'paste', algorithm: 'Greedy tweaked' }))).toBe('pasted');
    expect(allocationKind(alloc({ source: 'manual' }))).toBe('manual');
    expect(allocationKind(alloc({ algorithm: 'Popular' }))).toBe('other');
  });

  it('numbers allocations only when several share a name, and notices identical ones', () => {
    const all = [
      alloc({}),
      alloc({ assignments: [{ submissionId: 1, projectId: 2 }, { submissionId: 2, projectId: 1 }] }),
      alloc({ algorithm: 'Popular' }),
      alloc({ algorithm: 'Rank-maximal', assignments: [{ submissionId: 1, projectId: 2 }, { submissionId: 2, projectId: 1 }] }),
      alloc({ algorithm: 'Generous (1-sided preferences)' }),
    ];
    const labels = allocationLabels(all);
    expect(all.map((a) => allocationName(a, labels, t))).toEqual(['mostFirst (1)', 'mostFirst (2)', 'Popular', 'Rank-maximal', 'generous']);
    expect(labels.get(all[2]!.id)!.sameAs).toBe(all[0]);
    expect(labels.get(all[3]!.id)!.sameAs).toBe(all[1]);
    expect(labels.get(all[1]!.id)!.sameAs).toBeNull();
  });
});
