const crypto = require('crypto');

const BUCKET = 'recipe-images';
const DATA_URL_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/;

// The main photo is what the product details view shows (up to ~960px wide,
// 2x on retina), so it's kept at up to 1600px on its longest side. Cards
// use the smaller pre-cropped renditions below, so this size only costs
// bytes where someone opens the photo.
const MAX_IMAGE_SIZE = 1600;
// A second, smaller rendition for phones (served via srcset as "<name>-400.webp").
const SMALL_IMAGE_WIDTH = 400;
const SMALL_SUFFIX = `-${SMALL_IMAGE_WIDTH}`;
// Storefront cards show photos in a 16:10 box (object-fit: cover, centered),
// and most photos are tall phone shots, so a plain resize still sends a lot of
// image that gets cropped away. These are pre-cropped the same way the card
// crops them: "<name>-card-400.webp" and "<name>-card-800.webp" (for 2x screens).
// (sharp's "attention"/"entropy" crops were tried and picked pan edges and
// floor over the bread, so the crop stays centered.)
// Tall photos are different: a 16:10 band across the middle of a phone shot
// shows a slice of the loaf, so those cards show the middle 5:7 of the photo
// whole, centered over a blurred copy of itself.
const CARD_SIZES = [{ width: 400, height: 250 }, { width: 800, height: 500 }];
// Taller than this (height / width) counts as a tall photo.
const TALL_RATIO = 1.1;
// How much of a tall photo the card keeps: width x (width * TALL_REGION_RATIO).
const TALL_REGION_RATIO = 1.4;
const CARD_QUALITY = 80;
const WEBP_QUALITY = 82;
// A light sharpen after downscaling brings back crust and crumb texture.
const SHARPEN = { sigma: 0.6 };

let sharp = null;
try {
  sharp = require('sharp');
} catch (e) {
  console.warn('[Image Storage] sharp unavailable, images will be stored unoptimized:', e.message);
}

/**
 * Resize to at most MAX_IMAGE_SIZE on the longest side, sharpen lightly and convert to WebP. Returns the
 * original buffer/extension if sharp is missing or the image can't be decoded.
 */
async function optimizeImageBuffer(buffer, extension) {
  if (!sharp) return { buffer, extension, contentType: `image/${extension}` };
  try {
    const optimized = await sharp(buffer)
      .rotate() // honor EXIF orientation from phone cameras
      .resize({ width: MAX_IMAGE_SIZE, height: MAX_IMAGE_SIZE, fit: 'inside', withoutEnlargement: true })
      .sharpen(SHARPEN)
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
    return { buffer: optimized, extension: 'webp', contentType: 'image/webp' };
  } catch (e) {
    console.warn('[Image Storage] Optimization failed, storing original:', e.message);
    return { buffer, extension, contentType: `image/${extension}` };
  }
}

/**
 * Uploads a base64 data: URL image to Supabase Storage and returns its public URL.
 * Non-data-URL strings (already-hosted URLs) are returned unchanged.
 */
async function uploadInlineImage(supabase, dataUrl, { tenantId = 'shared' } = {}) {
  if (!supabase || typeof dataUrl !== 'string') return dataUrl;

  const match = dataUrl.match(DATA_URL_REGEX);
  if (!match) return dataUrl; // Not a base64 image (already a hosted URL) - leave as-is.

  const [, ext, base64Payload] = match;
  const original = Buffer.from(base64Payload, 'base64');
  const { buffer, extension, contentType } = await optimizeImageBuffer(original, ext === 'jpg' ? 'jpeg' : ext);
  const filename = `${tenantId}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${extension}`;

  const { error: uploadError } = await supabase.storage
    .from(BUCKET)
    .upload(filename, buffer, {
      contentType,
      cacheControl: '31536000',
      upsert: false
    });

  if (uploadError) {
    console.error('[Image Storage] Upload failed, falling back to inline image:', uploadError.message);
    return dataUrl; // Fail safe: keep the original base64 rather than losing the image.
  }

  // Phone-sized sibling; the storefront's srcset points at it by naming convention.
  if (extension === 'webp') {
    const small = await makeSmallVariant(buffer);
    if (small) {
      const { error: smallError } = await supabase.storage
        .from(BUCKET)
        .upload(smallVariantPath(filename), small, { contentType, cacheControl: '31536000', upsert: true });
      if (smallError) console.warn('[Image Storage] Small variant upload failed:', smallError.message);
    }
  }

  if (extension === 'webp') {
    for (const variant of await makeCardVariants(buffer)) {
      const { error: cardError } = await supabase.storage
        .from(BUCKET)
        .upload(cardVariantPath(filename, variant.width), variant.buffer, { contentType, cacheControl: '31536000', upsert: true });
      if (cardError) console.warn('[Image Storage] Card variant upload failed:', cardError.message);
    }
  }

  const { data } = supabase.storage.from(BUCKET).getPublicUrl(filename);
  return data.publicUrl;
}

/**
 * Builds the phone-sized rendition of an already-optimized WebP. Returns null
 * if sharp is unavailable or the image can't be decoded.
 */
async function makeSmallVariant(buffer) {
  if (!sharp) return null;
  try {
    return await sharp(buffer)
      .resize({ width: SMALL_IMAGE_WIDTH, withoutEnlargement: true })
      .sharpen(SHARPEN)
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  } catch (e) {
    console.warn('[Image Storage] Small variant failed:', e.message);
    return null;
  }
}

/**
 * A tall photo in a wide card: the middle of the photo shown whole, over a
 * blurred, slightly darkened copy that fills the rest of the card.
 */
async function tallCard(buffer, meta, width, height) {
  const regionHeight = Math.min(meta.height, Math.round(meta.width * TALL_REGION_RATIO));
  const region = await sharp(buffer)
    .extract({ left: 0, top: Math.round((meta.height - regionHeight) / 2), width: meta.width, height: regionHeight })
    .toBuffer();
  const backdrop = await sharp(buffer)
    .resize({ width, height, fit: 'cover' })
    .blur(Math.max(8, width / 30))
    .modulate({ brightness: 0.92 })
    .toBuffer();
  const photo = await sharp(region).resize({ width, height, fit: 'inside' }).sharpen(SHARPEN).toBuffer();
  const photoMeta = await sharp(photo).metadata();
  return sharp(backdrop)
    .composite([{ input: photo, left: Math.round((width - photoMeta.width) / 2), top: Math.round((height - photoMeta.height) / 2) }])
    .webp({ quality: CARD_QUALITY })
    .toBuffer();
}

/**
 * The card-shaped renditions ([{ width, buffer }]): wide photos center-cropped
 * to 16:10 like the storefront card, tall ones shown whole over a blurred
 * backdrop (see tallCard). Empty if sharp is unavailable or the image can't be decoded.
 */
async function makeCardVariants(buffer) {
  if (!sharp) return [];
  let meta;
  try {
    meta = await sharp(buffer).metadata();
  } catch (e) {
    console.warn('[Image Storage] Card variant failed:', e.message);
    return [];
  }
  const isTall = meta.width > 0 && meta.height / meta.width > TALL_RATIO;
  const variants = [];
  for (const { width, height } of CARD_SIZES) {
    try {
      const out = isTall ? await tallCard(buffer, meta, width, height) : await sharp(buffer)
        .resize({ width, height, fit: 'cover', position: 'centre', withoutEnlargement: true })
        .sharpen(SHARPEN)
        .webp({ quality: CARD_QUALITY })
        .toBuffer();
      variants.push({ width, buffer: out });
    } catch (e) {
      console.warn('[Image Storage] Card variant failed:', e.message);
    }
  }
  return variants;
}

/** "<path>/<name>.webp" -> "<path>/<name>-card-<width>.webp" */
function cardVariantPath(filename, width) {
  return filename.replace(/\.webp$/i, `-card-${width}.webp`);
}

/** "<path>/<name>.webp" -> "<path>/<name>-400.webp" */
function smallVariantPath(filename) {
  return filename.replace(/\.webp$/i, `${SMALL_SUFFIX}.webp`);
}

/**
 * Walks a recipe payload's image fields (images[] and imageUrl) and replaces any
 * inline base64 data with uploaded Supabase Storage URLs.
 */
async function externalizeRecipeImages(supabase, recipe, { tenantId } = {}) {
  const result = { ...recipe };
  // imageUrl is usually the same data URL as images[0]: upload it once.
  const uploads = new Map();
  const upload = (img) => {
    if (!uploads.has(img)) uploads.set(img, uploadInlineImage(supabase, img, { tenantId }));
    return uploads.get(img);
  };

  if (Array.isArray(result.images) && result.images.length > 0) {
    result.images = await Promise.all(result.images.map(upload));
  }

  if (result.imageUrl) {
    result.imageUrl = await upload(result.imageUrl);
  }

  return result;
}

module.exports = { uploadInlineImage, externalizeRecipeImages, optimizeImageBuffer, makeSmallVariant, smallVariantPath, makeCardVariants, cardVariantPath, CARD_SIZES, BUCKET, SMALL_SUFFIX };
