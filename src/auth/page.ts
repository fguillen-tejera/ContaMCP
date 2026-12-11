import { Buffer } from 'node:buffer';
import dmSans from './assets/dm-sans-latin.woff2.bin';

let encodedFont: string | undefined;

function embeddedFont(): string {
  // Defer base64 encoding so /mcp, /health, and scheduled cold starts never touch font bytes.
  encodedFont ??= Buffer.from(dmSans).toString('base64');
  return encodedFont;
}

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function authPage(title: string, content: string, english: boolean, nonce: string) {
  return `<!doctype html>
<html lang="${english ? 'en' : 'es-MX'}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#09090b">
<title>${escapeHtml(title)} · ContaMCP</title>
<style nonce="${escapeHtml(nonce)}">
@font-face {
  font-family: 'DM Sans';
  src: url('data:font/woff2;base64,${embeddedFont()}') format('woff2');
  font-weight: 400 750;
  font-display: swap;
}
:root {
  color-scheme: dark;
  --bg: #09090b;
  --fg: #fafafa;
  --muted: #97979f;
  --green: #a7d6bc;
  font: 16px/1.5 'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  color: var(--fg);
  background: var(--bg);
  font-synthesis: none;
  -webkit-font-smoothing: antialiased;
}
* { box-sizing: border-box; }
body { margin: 0; padding: clamp(32px, 7vw, 96px) 24px 32px; }
main { width: 100%; max-width: 380px; margin: 0 auto; text-align: center; overflow-wrap: anywhere; }
.brand { display: inline-flex; align-items: center; gap: 7px; font-size: 21px; font-weight: 650; letter-spacing: -.8px; }
.brand svg { width: 30px; height: 30px; }
.brand-muted { color: #9a9aa3; font-weight: 450; }
h1 { font-size: clamp(2rem, 6vw, 2.5rem); font-weight: 550; letter-spacing: -.05em; line-height: 1.1; margin: 20px 0 12px; }
p { margin: 0; }
p + p { margin-top: 12px; }
.description { color: #a6a6af; }
.description strong, footer strong { color: var(--fg); font-weight: 600; }
.server-url { border: 1px solid #242429; border-radius: 7px; padding: 12px; background: #ffffff05; font-size: .875rem; }
.actions { margin-top: 24px; }
button, input { font: inherit; }
button { cursor: pointer; }
button { border: 1px solid transparent; border-radius: 7px; min-height: 48px; padding: 13px 19px; }
.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  width: 100%;
  color: #151518;
  background: var(--fg);
  box-shadow: 0 1px 2px #00000040, inset 0 1px 0 white;
  font-size: 15px;
  font-weight: 600;
}
.primary:hover { background: #dfdfe4; }
.primary svg { flex: none; width: 17px; height: 17px; }
.cancel, footer a { width: fit-content; min-height: 44px; padding: 11px 8px; margin: 0 auto; font-size: .875rem; }
footer a, .cancel:hover { text-decoration: underline; text-underline-offset: 3px; }
footer a { color: var(--green); }
.cancel { background: transparent; color: var(--muted); }
:is(a, button, input):focus-visible { outline: 2px solid var(--green); outline-offset: 4px; }
.email-form { display: grid; gap: 12px; margin: 20px 0 8px; padding-top: 16px; border-top: 1px solid #242429; text-align: left; }
.email-form p { margin: 0; }
label { font-size: .875rem; font-weight: 600; }
input { display: block; width: 100%; min-height: 44px; margin-top: 4px; padding: 8px 10px; color: var(--fg); background: #ffffff05; border: 1px solid #66666d; border-radius: 7px; }
.email-form button { color: #d6d6de; background: #ffffff05; border-color: #ffffff20; font-weight: 600; }
.email-form button:hover { background: #ffffff0d; }
.muted, footer { color: var(--muted); font-size: .875rem; }
footer { margin-top: 12px; }
footer p + p { margin-top: 4px; }
footer a { display: inline-block; }
</style></head><body><main>
<div class="brand">
  <svg aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-linecap="round">
    <path d="M35.5 11.3a17.2 17.2 0 1 0 0 25.4" stroke-width="4"/>
    <path d="M21 20h11m-11 8h7" stroke-width="3.5"/>
  </svg>
  <span>Conta<span class="brand-muted">MCP</span></span>
</div>
<h1>${escapeHtml(title)}</h1>
${content}
</main></body></html>`;
}
