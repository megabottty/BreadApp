// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { reviewToken, isValidReviewToken, reviewUrl, displayName, validateReview, orderedRecipeIds } = require('./review-link.cjs');

describe('review links', () => {
  const saved = process.env.REVIEW_LINK_SECRET;
  beforeEach(() => { process.env.REVIEW_LINK_SECRET = 'test-secret'; });
  afterEach(() => { process.env.REVIEW_LINK_SECRET = saved; });

  it('accepts the token for its own order only', () => {
    const token = reviewToken('DD-1');
    expect(isValidReviewToken('DD-1', token)).toBe(true);
    expect(isValidReviewToken('DD-2', token)).toBe(false);
    expect(isValidReviewToken('DD-1', 'nope')).toBe(false);
    expect(isValidReviewToken('DD-1', undefined)).toBe(false);
  });

  it('builds a link to the review page', () => {
    expect(reviewUrl('https://shop.example/', 'DD-1')).toBe(`https://shop.example/review/DD-1?t=${reviewToken('DD-1')}`);
  });

  it('shows first name and last initial only', () => {
    expect(displayName('Ada  Lovelace')).toBe('Ada L.');
    expect(displayName('Cher')).toBe('Cher');
    expect(displayName('')).toBe('A customer');
  });

  it('validates rating and comment', () => {
    expect(validateReview({ rating: 5, comment: '  Great  ' })).toEqual({ rating: 5, comment: 'Great' });
    expect(validateReview({ rating: 6, comment: 'x' }).error).toBeTruthy();
    expect(validateReview({ rating: 4.5, comment: 'x' }).error).toBeTruthy();
    expect(validateReview({ rating: 3, comment: ' ' }).error).toBeTruthy();
    expect(validateReview({ rating: 3, comment: 'x'.repeat(1001) }).error).toBeTruthy();
  });

  it('lists each ordered recipe once', () => {
    expect(orderedRecipeIds([{ recipeId: 'a' }, { recipeId: 'b' }, { recipeId: 'a' }, {}])).toEqual(['a', 'b']);
  });
});
