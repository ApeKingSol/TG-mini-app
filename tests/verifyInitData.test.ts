import { describe, expect, it } from 'vitest';
import { extractInitData, verifyInitData } from '../netlify/functions/_shared/verifyInitData';
import { signInitData } from './helpers/initData';

const TOKEN = '123456:TEST-bot-token';

describe('verifyInitData', () => {
  it('accepts a correctly signed, fresh initData and returns the user', () => {
    const initData = signInitData(TOKEN, { id: 42, first_name: 'Ada' });
    expect(verifyInitData(initData, TOKEN)).toEqual({ id: '42', firstName: 'Ada' });
  });

  it('falls back to a Runner #NNNN name when Telegram sent none', () => {
    const initData = signInitData(TOKEN, { id: 987654321 });
    expect(verifyInitData(initData, TOKEN)).toEqual({ id: '987654321', firstName: 'Runner #4321' });
  });

  it('rejects data signed with a different bot token', () => {
    const initData = signInitData('999:other-token', { id: 42, first_name: 'Ada' });
    expect(verifyInitData(initData, TOKEN)).toBeNull();
  });

  it('rejects a tampered user id', () => {
    const initData = signInitData(TOKEN, { id: 42, first_name: 'Ada' });
    const tampered = initData.replace(encodeURIComponent('"id":42'), encodeURIComponent('"id":43'));
    expect(tampered).not.toBe(initData);
    expect(verifyInitData(tampered, TOKEN)).toBeNull();
  });

  it('rejects initData older than 24 hours', () => {
    const old = Math.floor(Date.now() / 1000) - 25 * 60 * 60;
    expect(verifyInitData(signInitData(TOKEN, { id: 42 }, old), TOKEN)).toBeNull();
  });

  it('rejects empty, "mock", hashless and garbage input once a token is configured', () => {
    expect(verifyInitData('', TOKEN)).toBeNull();
    expect(verifyInitData('mock', TOKEN)).toBeNull();
    expect(verifyInitData('auth_date=1&user=%7B%22id%22%3A1%7D', TOKEN)).toBeNull();
    expect(verifyInitData('hash=zz&auth_date=abc', TOKEN)).toBeNull();
  });

  it('without a bot token (local dev only) everyone is the shared DevRunner', () => {
    expect(verifyInitData('', undefined)).toEqual({ id: '123456789', firstName: 'DevRunner' });
  });
});

describe('extractInitData', () => {
  it('prefers the body, falls back to the header', () => {
    const req = new Request('http://x', { headers: { 'x-telegram-init-data': 'from-header' } });
    expect(extractInitData(req, { initData: 'from-body' })).toBe('from-body');
    expect(extractInitData(req, {})).toBe('from-header');
    expect(extractInitData(new Request('http://x'), null)).toBe('');
  });
});
