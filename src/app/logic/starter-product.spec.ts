import { CalculatedRecipe } from './bakers-math';
import { STARTER_PRODUCT_NAME, findStarterProduct, isStarterProduct } from './starter-product';

const product = (name: string, isHidden = false): CalculatedRecipe =>
  ({ name, isHidden } as unknown as CalculatedRecipe);

describe('starter product', () => {
  it('matches the starter by name, ignoring stray whitespace', () => {
    expect(isStarterProduct(product(` ${STARTER_PRODUCT_NAME} `))).toBe(true);
    expect(isStarterProduct(product('Plain Sourdough Bread'))).toBe(false);
  });

  it('finds the visible starter and ignores a hidden one', () => {
    expect(findStarterProduct([product('Dinner Rolls'), product(STARTER_PRODUCT_NAME)])?.name).toBe(STARTER_PRODUCT_NAME);
    expect(findStarterProduct([product(STARTER_PRODUCT_NAME, true)])).toBeNull();
    expect(findStarterProduct([])).toBeNull();
  });
});
