import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { CONSENT_REMEMBER_DAYS } from './approvals';
import { authPage, escapeHtml } from './page';

export function consentPage(
  details: ConsentDescription,
  handle: string,
  nonce: string,
  {
    english,
    chatGptConnection,
    emailSignIn,
    signInFailed,
  }: { english: boolean; chatGptConnection: boolean; emailSignIn: boolean; signInFailed: boolean },
) {
  const text = (es: string, en: string) => (english ? en : es);
  const ledger = details.scope.includes('ledger:read');
  const manageLedger = details.scope.includes('ledger:write');
  const manageExpenses = details.scope.includes('expenses:write');
  const access = manageLedger
    ? text(
        'podrá ver y actualizar tus registros de Conta.',
        'can view and update your Conta records.',
      )
    : ledger && manageExpenses
      ? text(
          'podrá consultar tus finanzas y administrar tus gastos.',
          'can read your finances and manage your expenses.',
        )
      : manageExpenses
        ? text('podrá consultar y administrar tus gastos.', 'can read and manage your expenses.')
        : ledger
          ? text('podrá ver tus registros de Conta.', 'can view your Conta records.')
          : text('podrá consultar tus gastos.', 'can read your expenses.');
  const title = text('Conecta Conta', 'Connect Conta');
  const escapedHandle = escapeHtml(handle);
  const clientName = chatGptConnection ? 'ChatGPT' : escapeHtml(details.clientName);
  const benefit = manageLedger
    ? text('Lleva tus finanzas en ChatGPT.', 'Track your finances in ChatGPT.')
    : manageExpenses
      ? text('Lleva tus gastos en ChatGPT.', 'Track your expenses in ChatGPT.')
      : ledger
        ? text('Consulta tus finanzas en ChatGPT.', 'Review your finances in ChatGPT.')
        : text('Consulta tus gastos en ChatGPT.', 'Review your expenses in ChatGPT.');
  const content = `${chatGptConnection ? `<p class="description">${benefit}</p>` : ''}
<p id="connection-access" class="${chatGptConnection ? 'muted' : 'description'}"><strong>${clientName}</strong> ${access}</p>
<form id="connection" class="actions" method="post" action="/authorize">
  <input type="hidden" name="handle" value="${escapedHandle}">
  <button class="primary" name="decision" value="approve" aria-describedby="connection-access">
    ${text('Continuar con Google', 'Continue with Google')}
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
  </button>
</form>
${
  emailSignIn
    ? `<details${signInFailed ? ' open' : ''}>
  <summary>${text('Usar correo electrónico', 'Use email instead')}</summary>
  <form class="email-form" method="post" action="/authorize">
    <input type="hidden" name="handle" value="${escapedHandle}">
    <input type="hidden" name="decision" value="approve">
    <input type="hidden" name="provider" value="firebase">
    ${signInFailed ? `<p role="alert">${text('No pudimos iniciar sesión. Revisa tus datos e inténtalo de nuevo.', 'Couldn’t sign in. Check your credentials and try again.')}</p>` : ''}
    <p class="muted">${text('Usa una cuenta de correo de ContaMCP. Las cuentas de Google tienen sus propios registros.', 'Use a ContaMCP email account. Google accounts have separate records.')}</p>
    <label>${text('Correo', 'Email')}<input type="email" name="email" autocomplete="username" maxlength="320" required></label>
    <label>${text('Contraseña de ContaMCP', 'ContaMCP password')}<input type="password" name="password" autocomplete="current-password" maxlength="4096" required></label>
    <button type="submit" aria-describedby="connection-access">${text('Iniciar sesión con correo', 'Sign in with email')}</button>
  </form>
</details>`
    : ''
}
<button class="cancel" form="connection" name="decision" value="deny">${text('Cancelar', 'Cancel')}</button>
<footer>
  <p>${text('Volverás a', 'You’ll return to')} <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
  ${details.clientDomain ? `<p>${text('Aplicación publicada por', 'App published by')} ${escapeHtml(details.clientDomain)}.</p>` : chatGptConnection ? '' : `<p>${text('Nombre proporcionado por la aplicación.', 'App name supplied by the application.')}</p>`}
  ${details.redirectIsLoopback ? `<p>${text('Continúa si tú iniciaste la conexión desde tu equipo.', 'Continue if you started the connection from your computer.')}</p>` : ''}
  ${emailSignIn ? '' : `<p>${text(`Recordaremos esta conexión durante ${CONSENT_REMEMBER_DAYS} días en este navegador.`, `We’ll remember this connection for ${CONSENT_REMEMBER_DAYS} days in this browser.`)}</p>`}
  <a href="https://contamcp.web.app/${english ? 'privacy' : 'privacidad'}" rel="noreferrer">${text('Privacidad', 'Privacy')}</a>
</footer>`;
  return authPage(title, content, english, nonce);
}

export function validScopeDependencies(scopes: readonly string[]) {
  return ['ledger', 'expenses'].every(
    (family) => !scopes.includes(`${family}:write`) || scopes.includes(`${family}:read`),
  );
}
