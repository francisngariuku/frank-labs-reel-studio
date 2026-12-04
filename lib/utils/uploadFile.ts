// Single client-side entry point for POST /api/upload.
// Keep uploads below Vercel's serverless request-body ceiling (about 4.5 MB).

export interface UploadResult { url: string; type?: string; filename?: string; size?: number; }

export class UploadError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = 'UploadError'; this.status = status; }
}

// 4 MiB leaves room for multipart boundaries under Vercel's 4.5 MB function limit.
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

export async function uploadFile(file: File, fallbackMessage = 'Upload failed', init?: { signal?: AbortSignal }): Promise<UploadResult> {
  if (file.size > MAX_UPLOAD_BYTES) throw new UploadError('This file is too large to upload here. Please choose a file smaller than 4 MB.', 413);
  if (file.size === 0) throw new UploadError('The selected file is empty.', 400);
  const formData = new FormData();
  formData.append('file', file);
  let response: Response;
  try {
    response = await fetch('/api/upload', { method: 'POST', body: formData, signal: init?.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new UploadError('The upload request could not reach the server. Check your connection and try again.', 0);
  }
  const body = await response.json().catch(() => null) as { error?: unknown; url?: unknown } | null;
  if (!response.ok) {
    const serverMessage = body && typeof body.error === 'string' ? body.error : null;
    const message = response.status === 413 ? 'This file is too large for the upload service. Please choose a file smaller than 4 MB.' : serverMessage || ('Upload failed (HTTP ' + response.status + '). Please try again.');
    throw new UploadError(message || fallbackMessage, response.status);
  }
  if (!body || typeof body.url !== 'string' || body.url === '') throw new UploadError(fallbackMessage, response.status);
  return body as UploadResult;
}