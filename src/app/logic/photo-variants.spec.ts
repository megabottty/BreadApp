import { cardPhotoSrcSet, fullPhotoSrcSet, isStoredPhoto, smallPhoto } from './photo-variants';

const stored = 'https://x.supabase.co/storage/v1/object/public/recipe-images/t/123-abc.webp';

describe('photo variants', () => {
  it('derives siblings for stored photos', () => {
    expect(isStoredPhoto(stored)).toBe(true);
    expect(smallPhoto(stored)).toBe(stored.replace('.webp', '-400.webp'));
    expect(fullPhotoSrcSet(stored)).toBe(`${stored.replace('.webp', '-400.webp')} 400w, ${stored} 1600w`);
    expect(cardPhotoSrcSet(stored)).toContain('-card-400.webp?v=2 400w');
    expect(cardPhotoSrcSet(stored)).toContain('-card-800.webp?v=2 800w');
  });

  it('leaves other photos alone', () => {
    const inline = 'data:image/jpeg;base64,AAAA';
    expect(isStoredPhoto(inline)).toBe(false);
    expect(smallPhoto(inline)).toBe(inline);
    expect(fullPhotoSrcSet(inline)).toBe('');
    expect(cardPhotoSrcSet('https://images.unsplash.com/photo-1')).toBe('');
  });
});
