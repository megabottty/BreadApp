// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { venmoHandle, venmoPayUrl } = require('./venmo.cjs');

describe('venmo', () => {
  const saved = process.env.VENMO_HANDLE;
  afterEach(() => { process.env.VENMO_HANDLE = saved; });

  it('strips a leading @ from the configured handle', () => {
    process.env.VENMO_HANDLE = '@some-baker';
    expect(venmoHandle()).toBe('some-baker');
  });

  it('builds a pay link with the amount and order number', () => {
    process.env.VENMO_HANDLE = 'some-baker';
    const url = new URL(venmoPayUrl(15.45, 'DD-ABC'));
    expect(url.origin + url.pathname).toBe('https://venmo.com/some-baker');
    expect(url.searchParams.get('txn')).toBe('pay');
    expect(url.searchParams.get('amount')).toBe('15.45');
    expect(url.searchParams.get('note')).toBe('The Daily Dough order #DD-ABC');
  });
});
