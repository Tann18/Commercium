import { NextRequest, NextResponse } from 'next/server';
import {
  DbFallbackStorageDriver,
  verifyBlobToken,
} from '@/server/storage/db-blob-driver';

export const runtime = 'nodejs';

export async function PUT(req: NextRequest) {
  try {
    const token = req.nextUrl.searchParams.get('token');
    if (!token) {
      return NextResponse.json({ error: 'Missing upload token' }, { status: 400 });
    }

    const payload = verifyBlobToken(token);
    if (!payload || payload.op !== 'PUT') {
      return NextResponse.json({ error: 'Invalid or expired upload token' }, { status: 403 });
    }

    const arrayBuffer = await req.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    if (buf.length === 0) {
      return NextResponse.json({ error: 'Empty upload payload' }, { status: 400 });
    }

    const contentType =
      req.headers.get('content-type') ||
      payload.contentType ||
      'application/octet-stream';

    const driver = new DbFallbackStorageDriver();
    const { eTag } = await driver.putObject(payload.bucket, payload.key, buf, contentType);

    return new NextResponse(null, {
      status: 200,
      headers: {
        ETag: `"${eTag}"`,
      },
    });
  } catch (error: any) {
    console.error('[storage/blob PUT] error:', error);
    return NextResponse.json(
      { error: error?.message || 'Storage upload failed' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const token = req.nextUrl.searchParams.get('token');
    if (!token) {
      return NextResponse.json({ error: 'Missing download token' }, { status: 400 });
    }

    const payload = verifyBlobToken(token);
    if (!payload || payload.op !== 'GET') {
      return NextResponse.json({ error: 'Invalid or expired download token' }, { status: 403 });
    }

    const driver = new DbFallbackStorageDriver();
    const blob = await driver.getBlobWithMetadata(payload.bucket, payload.key);
    if (!blob) {
      return NextResponse.json({ error: 'Blob not found' }, { status: 404 });
    }

    const fileName = payload.key.split('/').pop() || 'download.bin';
    const inline = req.nextUrl.searchParams.get('inline') === '1';

    return new NextResponse(new Uint8Array(blob.data), {
      status: 200,
      headers: {
        'Content-Type': blob.contentType || 'application/octet-stream',
        'Content-Length': String(blob.data.length),
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${fileName.replace(/"/g, '')}"`,
        'Cache-Control': 'private, max-age=60',
      },
    });
  } catch (error: any) {
    console.error('[storage/blob GET] error:', error);
    return NextResponse.json(
      { error: error?.message || 'Storage download failed' },
      { status: 500 }
    );
  }
}
