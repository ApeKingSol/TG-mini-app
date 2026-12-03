import { createHmac } from 'node:crypto';

/** Builds a Telegram Mini App initData string signed the way Telegram signs it
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app). */
export function signInitData(
  botToken: string,
  user: { id: number; first_name?: string },
  authDate = Math.floor(Date.now() / 1000),
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAH-test');
  params.set('user', JSON.stringify(user));
  const dataCheckString = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}
