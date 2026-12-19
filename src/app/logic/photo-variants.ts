/**
 * Product photos uploaded through server/utils/image-storage.cjs are stored as
 * "<name>.webp" (up to 1600px) with siblings found by naming convention:
 *   "<name>-400.webp"        400px wide, whole photo
 *   "<name>-card-400.webp"  16:10 center crop for cards (and -card-800 for 2x screens)
 * Anything else (inline data: URLs, external URLs) has no siblings.
 */

export function isStoredPhoto(url: string | null | undefined): url is string {
  return !!url && url.includes('/recipe-images/') && /\.webp$/i.test(url);
}

/** The 400px whole-photo sibling, or the photo itself. */
export function smallPhoto(url: string): string {
  return isStoredPhoto(url) ? url.replace(/\.webp$/i, '-400.webp') : url;
}

/** srcset for showing the whole photo, or '' when there are no siblings. */
export function fullPhotoSrcSet(url: string): string {
  return isStoredPhoto(url) ? `${smallPhoto(url)} 400w, ${url} 1600w` : '';
}

/**
 * Bump when the card renditions are regenerated in place (they're cached for
 * a year, so browsers only fetch new ones under a new URL).
 * v2 (2026-12-18): tall photos shown whole over a blurred backdrop.
 */
export const CARD_VERSION = 2;

/** srcset of the 16:10 card crops, or '' when there are no siblings. */
export function cardPhotoSrcSet(url: string): string {
  if (!isStoredPhoto(url)) return '';
  const card = (width: number): string => `${url.replace(/\.webp$/i, `-card-${width}.webp`)}?v=${CARD_VERSION}`;
  return `${card(400)} 400w, ${card(800)} 800w`;
}
