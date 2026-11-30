import { NextResponse } from 'next/server';
import { getSelectedFolder } from '../../../../db';
import { resolveDrive, driveError, appOrigin } from '../../../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Step 1 of an upload: open a Drive resumable session and give its URL to the
// browser, which then PUTs the file straight to Google.
//
// File bytes never pass through this server. That is what lets uploads be any
// size on Vercel, which rejects request bodies over 4.5 MB
// (FUNCTION_PAYLOAD_TOO_LARGE) before the route even runs.
//
// The session URL is the upload credential, scoped to this one file in this
// one folder, and Google expires it after a week if it is unused.
export async function POST(req) {
  const ctx = await resolveDrive(req);
  if (ctx.error) return ctx.error;
  if (!ctx.configured) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Google Drive is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ' +
          'GOOGLE_REFRESH_TOKEN and GOOGLE_DRIVE_FOLDER_ID in the environment.',
      },
      { status: 503 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  const name = str(body.name, 200) || 'file';
  const mime = str(body.mime, 100) || 'application/octet-stream';
  const uploader = str(body.uploader, 30);
  const description = str(body.description, 500);
  const size = Number(body.size);

  if (!Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ ok: false, error: 'File is empty.' }, { status: 400 });
  }

  const folderId = str(body.folderId, 200) || getSelectedFolder(ctx.accountId);
  if (!folderId) {
    return NextResponse.json(
      { ok: false, error: 'No Drive folder configured. Add one first.' },
      { status: 400 }
    );
  }

  // Drive only answers the browser's CORS requests for the origin named when
  // the session was opened. Prefer the browser's own Origin header.
  const origin = req.headers.get('origin') || appOrigin(req);

  try {
    const uploadUrl = await ctx.drive.createUploadSession({
      name,
      mime,
      size,
      uploader,
      description,
      folderId,
      origin,
    });
    return NextResponse.json({
      ok: true,
      uploadUrl,
      // OneDrive sessions take the file in Content-Range chunks of this many
      // bytes; 0 means one PUT of the whole file (Google Drive).
      chunkSize: ctx.drive.chunkedUpload || 0,
      // true: PATCH the description/uploader onto the file after uploading.
      metaAfterUpload: Boolean(ctx.drive.metaAfterUpload),
      file: { name, mime, size, uploader, description },
    });
  } catch (err) {
    return driveError(err, 'Could not start the upload.');
  }
}
