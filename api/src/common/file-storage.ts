import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Arquivos privados (imagens de estampas).
 *
 * - Com SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY: bucket privado do Supabase
 *   Storage (SUPABASE_BUCKET, padrão "prints"). A chave de serviço fica só na API.
 * - Sem elas: pasta local STORAGE_DIR (desenvolvimento). Na Vercel o disco não
 *   persiste, então ali o Supabase é obrigatório.
 *
 * O navegador nunca acessa o bucket: a API confere o login e entrega o arquivo.
 */
export interface StoredFile {
  body: Buffer;
  contentType: string;
}

const CONTENT_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function supabase() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  const bucket = process.env.SUPABASE_BUCKET ?? 'prints';
  return { url, key, bucket };
}

function localDir(): string {
  if (process.env.VERCEL) {
    throw new Error('Na Vercel, configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY para guardar imagens');
  }
  return path.resolve(process.env.STORAGE_DIR ?? './storage');
}

function objectUrl(s: { url: string; bucket: string }, key: string) {
  return `${s.url}/storage/v1/object/${encodeURIComponent(s.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

export async function putFile(key: string, body: Buffer, contentType: string): Promise<void> {
  const s = supabase();
  if (s) {
    const res = await fetch(objectUrl(s, key), {
      method: 'POST',
      headers: { authorization: `Bearer ${s.key}`, apikey: s.key, 'content-type': contentType, 'x-upsert': 'true' },
      body: new Uint8Array(body),
    });
    if (!res.ok) throw new Error(`Falha ao enviar imagem ao Storage (${res.status})`);
    return;
  }
  const file = path.join(localDir(), key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
}

export async function getFile(key: string): Promise<StoredFile | null> {
  const s = supabase();
  if (s) {
    const res = await fetch(objectUrl(s, key), { headers: { authorization: `Bearer ${s.key}`, apikey: s.key } });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`Falha ao ler imagem do Storage (${res.status})`);
    return { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }
  const file = path.join(localDir(), key);
  if (!existsSync(file)) return null;
  return { body: await readFile(file), contentType: CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' };
}
