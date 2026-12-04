import { encodeInstance, MATWS_PROBLEM_CLASS } from '@matwa/shared';

export class MatwsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

async function post(base: string, path: string, body: unknown, timeoutMs = 90_000): Promise<unknown> {
  let lastErr: MatwsError | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1500 * attempt));
    try {
      const res = await fetch(new URL(path, base), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return await res.json();
      lastErr = new MatwsError(`MATWA responded with HTTP ${res.status}`, res.status);
      if (res.status < 500) break;
    } catch (e) {
      lastErr = new MatwsError((e as Error).name === 'TimeoutError' ? 'MATWA did not respond in time' : 'MATWA is not reachable', 0);
    }
  }
  throw lastErr ?? new MatwsError('MATWA request failed', 0);
}

export async function checkInstance(base: string, text: string): Promise<Record<string, string>> {
  const res = (await post(base, 'check-file', { problemClass: MATWS_PROBLEM_CLASS, fileContents: encodeInstance(text) })) as {
    status: string;
    statusText: string | null;
    availableAlgs: Record<string, string>;
  };
  if (res.status !== 'success') throw new MatwsError(res.statusText ?? 'MATWA rejected the instance', 200);
  return res.availableAlgs;
}

export async function runAlgorithm(base: string, algorithm: string, text: string): Promise<unknown> {
  return post(base, 'run-algorithms', { problemClass: MATWS_PROBLEM_CLASS, algorithms: algorithm, fileContents: [encodeInstance(text)] });
}
