// describe/it/expect come from vitest's globals (see vitest.config.ts).
const sharp = require('sharp');
const { makeCardVariants, cardVariantPath } = require('./image-storage.cjs');

const photo = (width, height) => sharp({ create: { width, height, channels: 3, background: '#c8a070' } }).jpeg().toBuffer();

describe('makeCardVariants', () => {
  it('makes 16:10 cards at 400 and 800 wide for a wide photo', async () => {
    const variants = await makeCardVariants(await photo(1600, 900));
    const sizes = await Promise.all(variants.map(async v => { const m = await sharp(v.buffer).metadata(); return `${m.width}x${m.height}`; }));
    expect(sizes).toEqual(['400x250', '800x500']);
  });

  it('makes full-size 16:10 cards for a tall phone photo (shown whole over a blurred backdrop)', async () => {
    const variants = await makeCardVariants(await photo(900, 1600));
    const sizes = await Promise.all(variants.map(async v => { const m = await sharp(v.buffer).metadata(); return `${m.width}x${m.height}`; }));
    expect(sizes).toEqual(['400x250', '800x500']);
  });

  it('names cards after the photo', () => {
    expect(cardVariantPath('t/123.webp', 400)).toBe('t/123-card-400.webp');
  });
});
