<script lang="ts">
  import { Action } from '$lib/action.svelte';
  import { api } from '$lib/api';

  /** Access-code form: POSTs `{ code }` to `endpoint`, then calls `onunlocked`. */
  let { endpoint, label, submit, onunlocked }: { endpoint: string; label: string; submit: string; onunlocked: () => Promise<void> } = $props();
  let code = $state('');
  const act = new Action();

  async function unlock(e: SubmitEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api.post(endpoint, { code });
      await onunlocked();
    });
  }
</script>

<form class="space-y-3" onsubmit={unlock}>
  <label class="label" for="access-code">{label}</label>
  <input id="access-code" class="input font-mono tracking-wider" bind:value={code} autocomplete="off" autocapitalize="characters" required />
  {#if act.error}<p class="alert-error" role="alert">{act.error}</p>{/if}
  <button class="btn-primary w-full" disabled={act.busy || !code.trim()}>{submit}</button>
</form>
