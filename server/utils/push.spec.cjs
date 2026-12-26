// describe/it/expect come from vitest's globals (see vitest.config.ts).
const { parseSubscription, sendPush } = require('./push.cjs');

/** Minimal Supabase stand-in: one table of subscriptions, records deletes. */
function fakeSupabase(rows) {
  const deleted = [];
  return {
    deleted,
    from() {
      return {
        select() { return { eq: async () => ({ data: rows, error: null }) }; },
        delete() { return { eq: async (_col, id) => { deleted.push(id); return { error: null }; } }; }
      };
    }
  };
}

describe('parseSubscription', () => {
  it('accepts a browser PushSubscription', () => {
    expect(parseSubscription({ endpoint: 'https://push.example/abc', keys: { p256dh: 'k', auth: 'a' } }))
      .toEqual({ endpoint: 'https://push.example/abc', p256dh: 'k', auth: 'a' });
  });

  it('rejects missing keys or non-https endpoints', () => {
    expect(parseSubscription({ endpoint: 'http://push.example/abc', keys: { p256dh: 'k', auth: 'a' } })).toBeNull();
    expect(parseSubscription({ endpoint: 'https://push.example/abc', keys: { p256dh: 'k' } })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
  });
});

describe('sendPush', () => {
  const rows = [
    { id: 'live', endpoint: 'https://push.example/1', p256dh: 'k', auth: 'a' },
    { id: 'gone', endpoint: 'https://push.example/2', p256dh: 'k', auth: 'a' }
  ];

  it('sends to every device and deletes ones the push service says are gone', async () => {
    const supabase = fakeSupabase(rows);
    const sent = [];
    const sender = {
      sendNotification: async (sub, body) => {
        if (sub.endpoint.endsWith('/2')) throw Object.assign(new Error('Gone'), { statusCode: 410 });
        sent.push(JSON.parse(body));
      }
    };
    const result = await sendPush(supabase, 't1', { title: 'New order', body: 'hi' }, { sender });
    expect(result).toEqual({ sent: 1, removed: 1 });
    expect(sent).toEqual([{ title: 'New order', body: 'hi' }]);
    expect(supabase.deleted).toEqual(['gone']);
  });

  it('keeps a subscription after a temporary failure', async () => {
    const supabase = fakeSupabase(rows.slice(0, 1));
    const sender = { sendNotification: async () => { throw Object.assign(new Error('busy'), { statusCode: 503 }); } };
    const result = await sendPush(supabase, 't1', { title: 'x' }, { sender });
    expect(result).toEqual({ sent: 0, removed: 0 });
    expect(supabase.deleted).toEqual([]);
  });

  it('skips quietly when the bakery has no devices', async () => {
    const result = await sendPush(fakeSupabase([]), 't1', { title: 'x' }, { sender: { sendNotification: async () => {} } });
    expect(result.skipped).toBe('no devices');
  });
});
