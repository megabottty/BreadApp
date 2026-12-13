/**
 * Angular's server render puts two small inline <script>s in the page (the
 * event-replay "dispatch contract" that catches taps before the app has
 * loaded). Our CSP only allows scripts from our own origin, so the browser
 * blocked them. Instead of opening script-src to 'unsafe-inline', we allow
 * exactly those scripts by their SHA-256 hash, worked out from the HTML being
 * sent. Their content changes between Angular versions, so the hashes can't be
 * hard-coded. JSON data blocks (<script type="application/json">, like
 * ng-state) never run, so they need no hash.
 */
const crypto = require('crypto');

const INLINE_SCRIPT_REGEX = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const NON_EXECUTABLE_TYPE_REGEX = /\btype\s*=\s*["']?(?!text\/javascript|module|application\/javascript)[^"'\s>]+/i;

/** 'sha256-...' sources for every inline script in html that the browser would run. */
function inlineScriptHashes(html) {
  const hashes = new Set();
  for (const match of String(html || '').matchAll(INLINE_SCRIPT_REGEX)) {
    const [, attrs, body] = match;
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (NON_EXECUTABLE_TYPE_REGEX.test(attrs)) continue;
    if (!body.trim()) continue;
    hashes.add(`'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return [...hashes];
}

/** The CSP with the given hashes added to script-src (unchanged if none or no script-src). */
function addScriptHashes(csp, hashes) {
  if (!csp || !hashes.length) return csp;
  return String(csp).replace(/(^|;)\s*script-src\s+([^;]*)/i, (_m, sep, sources) => `${sep}script-src ${sources.trim()} ${hashes.join(' ')}`);
}

/** Before sending server-rendered html, let its inline scripts run (by hash). */
function allowInlineScripts(res, html) {
  const current = res.getHeader('Content-Security-Policy');
  const updated = addScriptHashes(current, inlineScriptHashes(html));
  if (updated && updated !== current) res.setHeader('Content-Security-Policy', updated);
}

module.exports = { inlineScriptHashes, addScriptHashes, allowInlineScripts };
