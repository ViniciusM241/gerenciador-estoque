import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFile, putFile } from './file-storage.js';

describe('file-storage com Supabase Storage', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('envia e lê do bucket privado com a chave de serviço', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://proj.supabase.co/');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        return init.method === 'POST'
          ? new Response('{}', { status: 200 })
          : new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } });
      }),
    );

    await putFile('prints/abc.png', Buffer.from([1, 2, 3]), 'image/png');
    const file = await getFile('prints/abc.png');

    expect(calls[0].url).toBe('https://proj.supabase.co/storage/v1/object/prints/prints/abc.png');
    expect(calls[0].init.headers).toMatchObject({ authorization: 'Bearer service-key', 'x-upsert': 'true', 'content-type': 'image/png' });
    expect(file).toEqual({ body: Buffer.from([1, 2, 3]), contentType: 'image/png' });
  });

  it('arquivo inexistente vira null; na Vercel sem Supabase, erro claro', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://proj.supabase.co');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    expect(await getFile('prints/x.png')).toBeNull();

    vi.unstubAllEnvs();
    vi.stubEnv('SUPABASE_URL', '');
    vi.stubEnv('VERCEL', '1');
    await expect(putFile('prints/x.png', Buffer.from([1]), 'image/png')).rejects.toThrow(/SUPABASE_URL/);
  });
});
