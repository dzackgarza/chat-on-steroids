import sharp from 'sharp';

import { getMetadata, readFile } from './filesystem.js';
import type { Granted } from '../sandbox.js';
import { imageMime, validateImageStructure, formatBytes, MAX_IMAGE_BYTES, type SupportedImageMime } from '../fsops.js';

export const VIEW_IMAGE_TOOL_NAME = 'view_image';

export const VIEW_IMAGE_DESCRIPTION =
  'View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.';

export const VIEW_IMAGE_PATH_DESCRIPTION = 'Local filesystem path to an image file.';

export const VIEW_IMAGE_DETAIL_DESCRIPTION =
  'Image detail level. Defaults to `high`; use `original` to preserve exact resolution.';

export const VIEW_IMAGE_UNSUPPORTED_MESSAGE =
  'view_image is not allowed because you do not support image inputs';

export const VIEW_IMAGE_INVALID_MESSAGE = 'unable to process image: invalid or unsupported image data';

const MAX_VIEW_IMAGE_WIRE_BYTES = 8 * 1024 * 1024;
const MAX_VIEW_IMAGE_WIRE_OVERHEAD = 64 * 1024;
export const MAX_VIEW_IMAGE_BYTES = Math.min(
  MAX_IMAGE_BYTES,
  Math.floor(((MAX_VIEW_IMAGE_WIRE_BYTES - MAX_VIEW_IMAGE_WIRE_OVERHEAD) * 3) / 4)
);
export const MAX_DECODED_IMAGE_BYTES = 64 * 1024 * 1024;
export const MAX_DECODED_IMAGE_PIXELS = 16 * 1024 * 1024;

export type ImageDetail = 'high' | 'original';

export const DEFAULT_IMAGE_DETAIL: ImageDetail = 'high';

export class ViewImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ViewImageError';
  }
}

export interface ViewImageResult {
  imageUrl: string;
  detail: ImageDetail;
  mimeType: SupportedImageMime;
  base64: string;
  bytes: number;
}

export interface ViewImageOptions {
  canRequestOriginalImageDetail: boolean;
}

export const DEFAULT_VIEW_IMAGE_OPTIONS: ViewImageOptions = {
  canRequestOriginalImageDetail: false
};

export function parseViewImageDetail(detail: string | undefined | null): ImageDetail | null {
  if (detail === undefined || detail === null) return null;
  if (detail === 'high') return 'high';
  if (detail === 'original') return 'original';
  throw new ViewImageError(
    `view_image.detail only supports \`high\` or \`original\`; omit \`detail\` for default high resized behavior, got \`${detail}\``
  );
}

export function dataUrlFromBytes(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}

async function decodesToPixels(data: Buffer): Promise<boolean> {
  try {
    const decoded = await sharp(data, {
      failOn: 'warning',
      limitInputPixels: MAX_DECODED_IMAGE_PIXELS,
      sequentialRead: true
    })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height, channels } = decoded.info;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return false;
    if (!Number.isInteger(channels) || channels <= 0 || channels > 4) return false;
    if (width * height > MAX_DECODED_IMAGE_PIXELS) return false;
    if (decoded.data.length > MAX_DECODED_IMAGE_BYTES) return false;
    return decoded.data.length === width * height * channels;
  } catch {
    return false;
  }
}

export async function validateImageBytes(data: Buffer): Promise<SupportedImageMime> {
  if (data.length > MAX_VIEW_IMAGE_BYTES) throw new ViewImageError(VIEW_IMAGE_INVALID_MESSAGE);
  const mime = imageMime(data);
  if (!mime) throw new ViewImageError(VIEW_IMAGE_INVALID_MESSAGE);
  try {
    validateImageStructure(data, mime);
  } catch {
    throw new ViewImageError(VIEW_IMAGE_INVALID_MESSAGE);
  }
  if (!(await decodesToPixels(data))) throw new ViewImageError(VIEW_IMAGE_INVALID_MESSAGE);
  return mime;
}

export async function viewImage(
  target: Granted,
  modelVisiblePath: string,
  detail: ImageDetail | null,
  options: ViewImageOptions = DEFAULT_VIEW_IMAGE_OPTIONS,
  maxBytes: number = MAX_VIEW_IMAGE_BYTES
): Promise<ViewImageResult> {
  let metadata;
  try {
    metadata = await getMetadata(target);
  } catch (error) {
    throw new ViewImageError(`unable to locate image at \`${modelVisiblePath}\`: ${describe(error, target.real, modelVisiblePath)}`);
  }

  if (!metadata.isFile) {
    throw new ViewImageError(`image path \`${modelVisiblePath}\` is not a file`);
  }

  const effectiveMaxBytes = Math.max(1, Math.min(MAX_VIEW_IMAGE_BYTES, Math.floor(maxBytes)));
  if (metadata.size > effectiveMaxBytes) {
    throw new ViewImageError(
      `unable to read image at \`${modelVisiblePath}\`: image is too large to return (${formatBytes(metadata.size)}; limit ${formatBytes(effectiveMaxBytes)})`
    );
  }

  let fileBytes: Buffer;
  try {
    fileBytes = await readFile(target, effectiveMaxBytes);
  } catch (error) {
    throw new ViewImageError(`unable to read image at \`${modelVisiblePath}\`: ${describe(error, target.real, modelVisiblePath)}`);
  }

  const mimeType = await validateImageBytes(fileBytes);

  const useOriginalDetail = options.canRequestOriginalImageDetail && detail === 'original';
  const imageDetail: ImageDetail = useOriginalDetail ? 'original' : DEFAULT_IMAGE_DETAIL;

  const base64 = fileBytes.toString('base64');
  return {
    imageUrl: dataUrlFromBytes('application/octet-stream', base64),
    detail: imageDetail,
    mimeType,
    base64,
    bytes: fileBytes.length
  };
}

function describe(error: unknown, realPath: string, modelVisiblePath: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(realPath).join(modelVisiblePath);
}
