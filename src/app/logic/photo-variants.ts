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

/** srcset of the 16:10 card crops, or '' when there are no siblings. */
export function cardPhotoSrcSet(url: string): string {
  if (!isStoredPhoto(url)) return '';
  return `${url.replace(/\.webp$/i, '-card-400.webp')} 400w, ${url.replace(/\.webp$/i, '-card-800.webp')} 800w`;
}
