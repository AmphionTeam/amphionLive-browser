/**
 * The number people see for their account (设置 → 账号): what they tell the service when they ask for more
 * time, without its id. The same in the hosted service's admin (accounts-admin.mjs, accountCode).
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export async function accountCode(id: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`amphionlive-account:${id}`)));
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[bytes[i]! % 32];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}
