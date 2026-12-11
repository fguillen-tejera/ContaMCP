import { authPage, escapeHtml } from './page';

export function loginPage(origin: string, emailSignIn: boolean, english: boolean, nonce: string) {
  const text = (es: string, en: string) => (english ? en : es);
  const endpoint = escapeHtml(`${origin}/mcp`);
  const title = text('Conecta tu asistente', 'Connect your assistant');
  const content = `<p class="description">${text('Agrega esta dirección en ChatGPT u otro cliente MCP compatible con OAuth:', 'Add this server address in ChatGPT or another OAuth-capable MCP client:')}</p>
<p class="server-url"><code>${endpoint}</code></p>
<p>${text('Al conectar, elige Google para acceder a tu registro.', 'Continue with Google from your assistant to connect your ledger.')}</p>
${emailSignIn ? `<p class="muted">${text('Si tienes una cuenta de correo de ContaMCP, usa el formulario de correo y contraseña. Las cuentas de correo tienen su propio registro.', 'If you have a ContaMCP email account, use the email and password form. Email accounts have a separate ledger.')}</p>` : ''}
`;
  return authPage(title, content, english, nonce);
}
