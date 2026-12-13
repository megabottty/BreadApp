// describe/it/expect come from vitest's globals (see vitest.config.ts).
const crypto = require('crypto');
const { inlineScriptHashes, addScriptHashes, allowInlineScripts } = require('./csp-inline.cjs');

const hashOf = (body) => `'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`;

describe('inlineScriptHashes', () => {
  it('hashes inline scripts that run, and skips external, JSON and empty ones', () => {
    const contract = '(()=>{window.x=1})();';
    const bootstrap = 'window.__jsaction_bootstrap(document.body,"ng",["click"],["blur"]);';
    const html = `
      <script type="text/javascript" id="ng-event-dispatch-contract">${contract}</script>
      <script>${bootstrap}</script>
      <script src="main.js" type="module"></script>
      <script id="ng-state" type="application/json">{"a":1}</script>
      <script>  </script>`;
    expect(inlineScriptHashes(html)).toEqual([hashOf(contract), hashOf(bootstrap)]);
  });

  it('returns nothing for html without inline scripts', () => {
    expect(inlineScriptHashes('<p>hi</p>')).toEqual([]);
  });
});

describe('addScriptHashes', () => {
  const csp = "default-src 'self';script-src 'self' https://js.stripe.com;style-src 'self'";

  it('appends hashes to script-src only', () => {
    expect(addScriptHashes(csp, ["'sha256-abc'"])).toBe(
      "default-src 'self';script-src 'self' https://js.stripe.com 'sha256-abc';style-src 'self'"
    );
  });

  it('does not touch script-src-attr', () => {
    const withAttr = "script-src-attr 'unsafe-inline';script-src 'self'";
    expect(addScriptHashes(withAttr, ["'sha256-abc'"])).toBe("script-src-attr 'unsafe-inline';script-src 'self' 'sha256-abc'");
  });

  it('leaves the policy alone when there are no hashes', () => {
    expect(addScriptHashes(csp, [])).toBe(csp);
  });
});

describe('allowInlineScripts', () => {
  it('rewrites the response CSP header', () => {
    const headers = { 'Content-Security-Policy': "script-src 'self'" };
    const res = { getHeader: (k) => headers[k], setHeader: (k, v) => { headers[k] = v; } };
    allowInlineScripts(res, '<script>go()</script>');
    expect(headers['Content-Security-Policy']).toBe(`script-src 'self' ${hashOf('go()')}`);
  });
});
