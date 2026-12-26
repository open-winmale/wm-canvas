import { describe, expect, it } from 'vitest';
import { buildSecretPayload, stripBearerPrefix } from './authSecretForm';

describe('authSecretForm', () => {
  it('无鉴权返回空密钥对象', () => {
    expect(buildSecretPayload('none', { tokenValue: 'ignored' })).toEqual({});
  });

  it('Bearer 与 API Key 直接接收纯 token 值并去掉误粘的 Bearer 前缀，空值返回空对象用于保留已存密钥', () => {
    expect(buildSecretPayload('bearer', { tokenValue: '  abc123  ' })).toEqual({ token: 'abc123' });
    expect(buildSecretPayload('bearer', { tokenValue: 'Bearer xyz-999' })).toEqual({ token: 'xyz-999' });
    expect(buildSecretPayload('api_key_header', { tokenValue: 'key-777' })).toEqual({ token: 'key-777' });
    expect(buildSecretPayload('api_key_header', { tokenValue: '   ' })).toEqual({});
    expect(stripBearerPrefix('bearer  token123')).toBe('token123');
  });

  it('Basic Auth 组装 username 与 password', () => {
    expect(buildSecretPayload('basic', { username: ' alice ', password: 'pw-1' })).toEqual({ username: 'alice', password: 'pw-1' });
    expect(buildSecretPayload('basic', { username: '', password: '' })).toEqual({});
  });

  it('自定义模板按行键名收集非空密钥值', () => {
    const payload = buildSecretPayload('template', {
      customRows: [
        { key: 'apiKey', value: 'k1' },
        { key: 'appId', value: ' a2 ' },
        { key: '', value: 'ignored-no-key' },
        { key: 'emptyKey', value: '   ' },
      ],
    });
    expect(payload).toEqual({ apiKey: 'k1', appId: 'a2' });
  });
});
