import JSZip from 'jszip';

export interface OoxmlValidationResult {
  valid: boolean;
  rejectionReason?: string;
  entryCount?: number;
  totalUncompressedBytes?: number;
}

export const SUPPORTED_OOXML_MIME_TYPES = {
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PPTX: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;

export const MAX_OOXML_ENTRIES = 2000;
export const MAX_OOXML_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_CONTENT_TYPES_BYTES = 256 * 1024; // 256 KiB
export const MAX_SUSPICIOUS_COMPRESSION_RATIO = 100;

/**
 * Validates whether an in-memory buffer is a valid, secure, standards-compliant
 * Open Packaging Conventions (OPC / ISO/IEC 29500 / ECMA-376) document package.
 *
 * Enforces:
 * 1. Valid ZIP structure and magic bytes (PK\x03\x04).
 * 2. Path safety: rejects directory traversal (../), absolute paths, and null bytes.
 * 3. Zip-bomb defense: checks entry limits, uncompressed size limits, and extreme compression ratios.
 * 4. Required root parts: [Content_Types].xml and _rels/.rels.
 * 5. Format-specific main parts:
 *    - DOCX: word/document.xml and wordprocessingml content type in [Content_Types].xml
 *    - XLSX: xl/workbook.xml and spreadsheetml content type in [Content_Types].xml
 *    - PPTX: ppt/presentation.xml and presentationml content type in [Content_Types].xml
 */
export async function validateOoxmlPackage(
  buffer: Buffer | Uint8Array,
  expectedMimeType: string
): Promise<OoxmlValidationResult> {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  // 1. Minimum ZIP file size check (end of central directory record is at least 22 bytes)
  if (buf.length < 30) {
    return { valid: false, rejectionReason: 'MALFORMED_ARCHIVE' };
  }

  // 2. Magic byte verification (PK\x03\x04 or PK\x05\x06 for empty zip)
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) {
    return { valid: false, rejectionReason: 'MAGIC_BYTES_MIME_MISMATCH' };
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buf);
  } catch (err: any) {
    return { valid: false, rejectionReason: 'MALFORMED_ARCHIVE' };
  }

  const entries = Object.keys(zip.files);

  // 3. Bound entry count
  if (entries.length === 0 || entries.length > MAX_OOXML_ENTRIES) {
    return {
      valid: false,
      rejectionReason: entries.length === 0 ? 'OOXML_PACKAGE_INVALID' : 'ZIP_BOMB_TOO_MANY_ENTRIES',
    };
  }

  // 4. Archive Path Traversal & Safety Check
  let totalUncompressed = 0;
  for (const entryName of entries) {
    // Unsafe path checks: traversal, root-relative, drive letters, null bytes
    if (
      entryName.includes('../') ||
      entryName.includes('..\\') ||
      entryName.startsWith('/') ||
      entryName.startsWith('\\') ||
      entryName.includes('\0') ||
      /^[a-zA-Z]:/.test(entryName)
    ) {
      return { valid: false, rejectionReason: 'UNSAFE_ARCHIVE_PATH' };
    }

    const zipObj = zip.files[entryName];
    if (zipObj && !zipObj.dir) {
      const data = (zipObj as any)._data;
      const uncompressedSize: number = data?.uncompressedSize ?? 0;
      const compressedSize: number = data?.compressedSize ?? 0;

      totalUncompressed += uncompressedSize;

      // Zip bomb / suspicious compression ratio defense
      if (
        uncompressedSize > 1024 * 1024 &&
        compressedSize > 0 &&
        uncompressedSize / compressedSize > MAX_SUSPICIOUS_COMPRESSION_RATIO
      ) {
        return { valid: false, rejectionReason: 'SUSPICIOUS_COMPRESSION_RATIO' };
      }
    }
  }

  if (totalUncompressed > MAX_OOXML_UNCOMPRESSED_BYTES) {
    return { valid: false, rejectionReason: 'ZIP_BOMB_MAX_SIZE_EXCEEDED' };
  }

  // 5. Verify Core OPC Required Package Parts
  const contentTypesEntry = zip.file('[Content_Types].xml');
  const globalRelsEntry = zip.file('_rels/.rels');

  if (!contentTypesEntry || !globalRelsEntry) {
    return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
  }

  // 6. Bounded read of [Content_Types].xml
  const contentTypesData = (contentTypesEntry as any)._data;
  if (contentTypesData && contentTypesData.uncompressedSize > MAX_CONTENT_TYPES_BYTES) {
    return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
  }

  let contentTypesXml: string;
  try {
    contentTypesXml = await contentTypesEntry.async('text');
  } catch {
    return { valid: false, rejectionReason: 'MALFORMED_ARCHIVE' };
  }

  // 7. Format-Specific OPC Structural & Content-Type Invariants
  if (
    expectedMimeType === SUPPORTED_OOXML_MIME_TYPES.DOCX ||
    expectedMimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml' ||
    expectedMimeType.includes('wordprocessingml')
  ) {
    const documentEntry = zip.file('word/document.xml');
    if (!documentEntry) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
    const hasWordContentType =
      contentTypesXml.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') ||
      contentTypesXml.includes('wordprocessingml');
    if (!hasWordContentType) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
  } else if (
    expectedMimeType === SUPPORTED_OOXML_MIME_TYPES.XLSX ||
    expectedMimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml' ||
    expectedMimeType.includes('spreadsheetml')
  ) {
    const workbookEntry = zip.file('xl/workbook.xml');
    if (!workbookEntry) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
    const hasSheetContentType =
      contentTypesXml.includes('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') ||
      contentTypesXml.includes('spreadsheetml');
    if (!hasSheetContentType) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
  } else if (
    expectedMimeType === SUPPORTED_OOXML_MIME_TYPES.PPTX ||
    expectedMimeType === 'application/vnd.openxmlformats-officedocument.presentationml' ||
    expectedMimeType.includes('presentationml')
  ) {
    const presentationEntry = zip.file('ppt/presentation.xml');
    if (!presentationEntry) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
    const hasPresentationContentType =
      contentTypesXml.includes('application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml') ||
      contentTypesXml.includes('presentationml');
    if (!hasPresentationContentType) {
      return { valid: false, rejectionReason: 'OOXML_PACKAGE_INVALID' };
    }
  } else {
    // Unrecognized or mismatched OOXML MIME type
    return { valid: false, rejectionReason: 'MIME_TYPE_DISALLOWED' };
  }

  return {
    valid: true,
    entryCount: entries.length,
    totalUncompressedBytes: totalUncompressed,
  };
}
