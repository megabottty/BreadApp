// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { scanReceipt, parseDataUrl, cleanResult } = require('./receipt-scan.cjs');

const tinyJpeg = 'data:image/jpeg;base64,' + Buffer.from('fake image').toString('base64');

describe('parseDataUrl', () => {
  it('accepts image data URLs and rejects anything else', () => {
    expect(parseDataUrl(tinyJpeg).mediaType).toBe('image/jpeg');
    expect(() => parseDataUrl('data:application/pdf;base64,AAAA')).toThrow();
    expect(() => parseDataUrl('https://example.com/r.jpg')).toThrow();
  });
});

describe('cleanResult', () => {
  it('drops pantry matches that are not real pantry names and bad numbers', () => {
    const result = cleanResult({
      store: 'Costco', date: '2026-12-20', total: 31.5,
      lines: [
        { text: 'KS BREAD FLOUR 25LB', pantryItem: 'Bread Flour', quantity: 25, unit: 'lb', price: 14.99, isIngredient: true },
        { text: 'BUTTER', pantryItem: 'Made Up', quantity: -1, unit: 'stone', price: 9.99, isIngredient: true }
      ]
    }, ['Bread Flour', 'Butter']);
    expect(result.lines[0]).toEqual({ text: 'KS BREAD FLOUR 25LB', pantryItem: 'Bread Flour', quantity: 25, unit: 'lb', price: 14.99, isIngredient: true });
    expect(result.lines[1]).toMatchObject({ pantryItem: null, quantity: null, unit: null });
  });
});

describe('scanReceipt', () => {
  const fakeClient = (response) => {
    const calls = [];
    return { calls, beta: { messages: { create: async (params) => { calls.push(params); return response; } } } };
  };

  it('sends the photo and pantry list, and returns cleaned lines', async () => {
    const api = fakeClient({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ store: 'Smiths', date: null, total: 5, lines: [{ text: 'EGGS 18CT', pantryItem: 'Egg', quantity: 18, unit: 'each', price: 5, isIngredient: true }] }) }]
    });
    const result = await scanReceipt(tinyJpeg, ['Egg'], { anthropic: api });
    expect(result.lines[0].pantryItem).toBe('Egg');
    const sent = api.calls[0];
    expect(sent.model).toBe('claude-opus-5-5');
    expect(sent.output_config.format.type).toBe('json_schema');
    expect(sent.messages[0].content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/jpeg' } });
    expect(sent.messages[0].content[1].text).toContain('- Egg');
  });

  it('reports a refusal as an unreadable receipt', async () => {
    const api = fakeClient({ stop_reason: 'refusal', content: [] });
    await expect(scanReceipt(tinyJpeg, [], { anthropic: api })).rejects.toMatchObject({ status: 422 });
  });
});
