import type { ApiErrorBody, ErrorCode } from '@matwa/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode | 'NETWORK',
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers as Record<string, string>) };
  let payload: BodyInit | undefined;
  if (body instanceof Blob || body instanceof ArrayBuffer) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Network error');
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'INTERNAL', err?.message ?? res.statusText, err?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(p: string, headers?: Record<string, string>) => request<T>('GET', p, undefined, { headers }),
  post: <T>(p: string, b: unknown = {}, headers?: Record<string, string>) => request<T>('POST', p, b, { headers }),
  patch: <T>(p: string, b: unknown) => request<T>('PATCH', p, b),
  put: <T>(p: string, b: unknown, init?: RequestInit) => request<T>('PUT', p, b, init),
  del: <T>(p: string, b?: unknown) => request<T>('DELETE', p, b),
};

/** Upload with progress (XHR, because fetch has no upload progress). */
export function uploadFile(
  slug: string,
  file: File,
  opts: { visibility: string; projectId: number | null },
  onProgress: (fraction: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/admin/${slug}/files`);
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Visibility', opts.visibility);
    if (opts.projectId) xhr.setRequestHeader('X-Project-Id', String(opts.projectId));
    if (file.type) xhr.setRequestHeader('Content-Type', file.type);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else {
        const err = (data as ApiErrorBody | null)?.error;
        reject(new ApiError(xhr.status, err?.code ?? 'INTERNAL', err?.message ?? 'Upload failed', err?.details));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'Network error'));
    xhr.send(file);
  });
}

/**
 * Uploads an image for embedding in Markdown and returns its URL. With `projectId` it follows that project's
 * visibility (hidden in draft and once withdrawn), like the description it belongs to.
 */
export async function uploadImage(slug: string, file: File, projectId: number | null = null): Promise<string> {
  const dto = (await uploadFile(slug, file, { visibility: 'both', projectId }, () => {})) as { uuid: string };
  return `/api/files/${dto.uuid}`;
}
