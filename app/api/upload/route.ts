import { NextRequest, NextResponse } from 'next/server';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { detectMediaKind, type MediaKind } from './detect';
import { logError } from '@/lib/utils/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Vercel Functions reject request bodies above ~4.5 MB before this route runs.
// Keep the accepted file size at 4 MiB to leave room for multipart overhead.
const MAX_FILE_SIZE = 4 * 1024 * 1024;
const BUCKET = 'reel-assets';
const SIGNED_URL_TTL_SECONDS = 60 * 60;

const MIME_BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
};

const EXTENSIONS_BY_KIND: Record<MediaKind, readonly string[]> = {
  image: ['.jpg', '.jpeg', '.png', '.webp'],
  audio: ['.mp3', '.wav'],
  video: ['.mp4'],
};

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

function storageHeaders(apiKey: string) {
  return {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
  };
}

export async function POST(request: NextRequest) {
  try {
    const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceKey) {
      return jsonError('Storage is not configured for this deployment. Check the server environment variables.', 503);
    }

    const formData = await request.formData();
    const file = formData.get('file');

    if (!(file instanceof File)) {
      return jsonError('No file provided', 400);
    }

    if (file.size === 0) {
      return jsonError('The selected file is empty.', 400);
    }

    if (file.size > MAX_FILE_SIZE) {
      return jsonError('File exceeds the 4MB upload limit. Please choose a smaller file.', 413);
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const kind = detectMediaKind(buffer);
    if (!kind) {
      return jsonError('Unsupported or unrecognized file content.', 415);
    }

    const extension = path.extname(file.name).toLowerCase();
    if (!EXTENSIONS_BY_KIND[kind].includes(extension)) {
      return jsonError('This file format is not enabled. Use JPG, PNG, WebP, MP3, WAV, or MP4.', 415);
    }

    const contentType = MIME_BY_EXTENSION[extension];
    if (!contentType) {
      return jsonError('Unsupported file format.', 415);
    }

    const objectPath = `${kind}/${randomUUID()}${extension}`;
    const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
    const baseUrl = `${supabaseUrl}/storage/v1`;
    const headers = storageHeaders(serviceKey);

    const uploadResponse = await fetch(`${baseUrl}/object/${BUCKET}/${encodedPath}`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': contentType,
        'Cache-Control': '3600',
        'x-upsert': 'false',
      },
      body: new Uint8Array(buffer),
      cache: 'no-store',
    });

    if (!uploadResponse.ok) {
      const detail = await uploadResponse.text().catch(() => '');
      logError('[upload] Supabase Storage rejected an upload', {
        status: uploadResponse.status,
        detail: detail.slice(0, 500),
      });
      return jsonError(
        uploadResponse.status === 413
          ? 'File exceeds the storage bucket size limit.'
          : 'Supabase Storage could not save this file. Check the bucket upload restrictions.',
        uploadResponse.status === 413 ? 413 : 502,
      );
    }

    const signResponse = await fetch(`${baseUrl}/object/sign/${BUCKET}/${encodedPath}`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ expiresIn: SIGNED_URL_TTL_SECONDS }),
      cache: 'no-store',
    });

    if (!signResponse.ok) {
      // Remove the uploaded object if signing fails, so we don't leave an
      // inaccessible orphan in the private bucket.
      await fetch(`${baseUrl}/object/${BUCKET}/${encodedPath}`, {
        method: 'DELETE',
        headers: headers,
        cache: 'no-store',
      }).catch(() => undefined);
      logError('[upload] Supabase Storage could not sign the uploaded object', {
        status: signResponse.status,
        detail: (await signResponse.text().catch(() => '')).slice(0, 500),
      });
      return jsonError('The file was saved but a secure viewing link could not be created. Please retry.', 502);
    }

    const signedData = await signResponse.json() as { signedURL?: string };
    if (!signedData.signedURL) {
      return jsonError('The file was saved but Storage returned no secure viewing link.', 502);
    }

    const url = signedData.signedURL.startsWith('http')
      ? signedData.signedURL
      : `${baseUrl}${signedData.signedURL.startsWith('/') ? '' : '/'}${signedData.signedURL}`;

    return NextResponse.json({
      url,
      type: kind,
      filename: path.basename(file.name),
      size: file.size,
      expiresIn: SIGNED_URL_TTL_SECONDS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/multipart|boundary|malformed|unexpected end/i.test(message)) {
      return jsonError('The upload request was incomplete. Please try again with a file under 10MB.', 400);
    }
    const errorId = randomUUID().slice(0, 8);
    logError(`[upload:${errorId}] upload failed`, err);
    return jsonError(`Upload failed. Reference: ${errorId}`, 500);
  }
}
