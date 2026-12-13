#!/usr/bin/env node
/**
 * One-off backfill: creates the card-shaped "<name>-card-400.webp" and
 * "<name>-card-800.webp" renditions (16:10, center-cropped like the storefront
 * card) for every recipe photo already stored as WebP. New uploads get them
 * automatically (see utils/image-storage.cjs). Only adds new files; the
 * original photos are never touched. Safe to re-run.
 *
 * Usage: node server/scripts/make-card-image-variants.cjs [--dry-run]
 */
require('dotenv').config({ quiet: true });
const { createClient } = require('@supabase/supabase-js');
const { makeCardVariants, cardVariantPath, BUCKET } = require('../utils/image-storage.cjs');

const dryRun = process.argv.includes('--dry-run');
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY);
const marker = `/${BUCKET}/`;

async function main() {
  const { data: recipes, error } = await supabase.from('bakery_recipes').select('name,images');
  if (error) { console.error(error.message); process.exit(1); }

  const urls = new Set(recipes.flatMap((r) => r.images || []).filter((u) => typeof u === 'string' && u.includes(marker) && /\.webp$/i.test(u)));
  let made = 0;
  for (const url of urls) {
    const objectPath = url.slice(url.indexOf(marker) + marker.length);
    const res = await fetch(url);
    if (!res.ok) { console.warn('download failed', url); continue; }
    const original = Buffer.from(await res.arrayBuffer());
    const variants = await makeCardVariants(original);
    const sizes = [];
    for (const v of variants) {
      sizes.push(`${v.width}: ${Math.round(v.buffer.length / 1024)}KB`);
      if (dryRun) continue;
      const { error: upErr } = await supabase.storage.from(BUCKET).upload(cardVariantPath(objectPath, v.width), v.buffer, {
        contentType: 'image/webp', cacheControl: '31536000', upsert: true
      });
      if (upErr) { console.warn('upload failed', objectPath, v.width, upErr.message); continue; }
      made++;
    }
    console.log(`  ${objectPath.split('/').pop()} (${Math.round(original.length / 1024)}KB) -> ${sizes.join(', ')}`);
  }
  console.log(`\n${dryRun ? '[dry run] ' : ''}Card variants uploaded: ${made} (${urls.size} photos)`);
}

main();
