import { ApiError } from './api';
import { t, tError, type MessageKey } from './i18n/index.svelte';

/**
 * Busy/error state of a user-triggered API call, replacing the repeated
 * `busy = true; error = null; try {…} catch {…} finally { busy = false }` pattern:
 *
 *   const save = new Action();
 *   if (await save.run(() => api.patch(…))) { …success… }
 *   {#if save.error}…{/if}  <button disabled={save.busy}>
 */
export class Action {
  busy = $state(false);
  error = $state<string | null>(null);

  /** Runs `fn`; on failure stores a translated message (or `describe(e)`) and resolves to false. */
  async run(fn: () => Promise<unknown>, describe?: (e: unknown) => string | null | undefined): Promise<boolean> {
    this.busy = true;
    this.error = null;
    try {
      await fn();
      return true;
    } catch (e) {
      this.error = describe?.(e) ?? tError(e instanceof ApiError ? e.code : 'INTERNAL');
      return false;
    } finally {
      this.busy = false;
    }
  }
}

/** Message for errors that carry `details.reason`, e.g. `reasonMessage('transition')` -> "transition.no_projects". */
export const reasonMessage = (prefix: string) => (e: unknown) => {
  const reason = e instanceof ApiError ? (e.details as { reason?: string } | undefined)?.reason : undefined;
  return reason ? t(`${prefix}.${reason}` as MessageKey) : null;
};
