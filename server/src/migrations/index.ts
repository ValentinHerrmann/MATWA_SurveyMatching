// Ordered registry of all migrations. APPEND ONLY.
// Adding a migration: create NNNN_name.ts, append it here, run `pnpm --filter ./server run migrations:lock`
// and `pnpm db:fixture` (see docs/MIGRATIONS.md).
import type { Migration } from './types';
import * as m0001 from './0001_init';
import * as m0002 from './0002_encrypt_at_rest';

export const migrations: Migration[] = [m0001, m0002];

export const HEAD = migrations.length;
