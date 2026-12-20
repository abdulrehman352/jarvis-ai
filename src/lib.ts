export type Attachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  data?: string; // base64 (images, pdf, audio)
  text?: string; // plain text files
};

export type GenImage = { mimeType: string; data: string };

export type Msg = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  ts: number;
  model?: string;
  error?: boolean;
  attachments?: Attachment[];
  images?: GenImage[];
  kind?: 'chat' | 'image';
};

export type Conversation = { id: string; title: string; topic: string; messages: Msg[]; updated: number };

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/* ---------- tiny IndexedDB key-value store (handles large image data) ---------- */
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('jarvis_db', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function dbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const r = db.transaction('kv').objectStore('kv').get(key);
      r.onsuccess = () => resolve(r.result as T);
      r.onerror = () => reject(r.error);
    });
  } catch { return undefined; }
}
export async function dbSet(key: string, value: unknown) {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* ignore */ }
}

/* ---------- attachments ---------- */
export const MAX_FILES = 6;
export const MAX_BYTES = 15 * 1024 * 1024;

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|yaml|yml|html|css|js|jsx|ts|tsx|py|java|c|cpp|h|cs|go|rs|rb|php|sql|sh|log|ini|toml|env)$/i;

function readAs(file: File | Blob, mode: 'text' | 'dataurl'): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    mode === 'text' ? r.readAsText(file) : r.readAsDataURL(file);
  });
}

async function shrinkImage(file: File, max = 2000): Promise<{ data: string; mimeType: string }> {
  const url = await readAs(file, 'dataurl');
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return { data: url.split(',')[1], mimeType: file.type };
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read image')); i.src = url;
  });
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  if (scale === 1 && file.size < 4 * 1024 * 1024) return { data: url.split(',')[1], mimeType: file.type };
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const out = c.toDataURL('image/jpeg', 0.88);
  return { data: out.split(',')[1], mimeType: 'image/jpeg' };
}

export async function fileToAttachment(file: File): Promise<Attachment> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 15 MB`);
  const base = { id: uid(), name: file.name || 'pasted-image.png', size: file.size };
  const type = file.type || '';
  if (type.startsWith('image/')) {
    const { data, mimeType } = await shrinkImage(file);
    return { ...base, mimeType, data };
  }
  if (type === 'application/pdf' || type.startsWith('audio/') || type.startsWith('video/')) {
    const url = await readAs(file, 'dataurl');
    return { ...base, mimeType: type, data: url.split(',')[1] };
  }
  if (type.startsWith('text/') || TEXT_EXT.test(file.name) || type === 'application/json') {
    const text = await readAs(file, 'text');
    return { ...base, mimeType: 'text/plain', text: text.slice(0, 400_000) };
  }
  throw new Error(`${file.name}: this file type is not supported (use images, PDF, audio, or text/code files)`);
}

export const dataUrl = (i: { mimeType: string; data?: string }) => `data:${i.mimeType};base64,${i.data}`;

/* ---------- language detection ---------- */
const ROMAN_URDU = /\b(hai|hain|kya|kaise|kaisa|mujhe|mera|meri|mere|aap|tum|nahi|nahin|aur|ko|ka|ki|ke|se|me|mein|thoda|samjhao|batao|karo|kar|ho|raha|rahi|yaad|rakho|naam|acha|accha|theek|bhi|toh|abhi|lekin|kyun|kyu|isi|iss|is)\b/gi;
export function detectLang(text: string): { label: string; rtl: boolean } {
  if (/[\u0600-\u06FF]/.test(text)) return { label: 'Urdu (RTL)', rtl: true };
  const hits = (text.match(ROMAN_URDU) || []).length;
  if (hits >= 2) return { label: 'Roman Urdu (LTR)', rtl: false };
  return { label: 'English (LTR)', rtl: false };
}

/* ---------- chat / image API ---------- */
export type ChatOpts = { mode: string; tone: string; depth: string; memory: string[]; search: boolean };

function prepareHistory(messages: Msg[]) {
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  return messages
    .filter((m) => !m.error)
    .map((m, i) => {
      const keepFiles = m.role === 'user' && messages.indexOf(m) >= Math.max(0, lastUserIdx - 2);
      let text = m.text || (m.images?.length ? '[generated an image]' : '');
      const atts = m.attachments || [];
      if (!keepFiles && atts.length) text += `\n[earlier attachments: ${atts.map((a) => a.name).join(', ')}]`;
      return {
        role: m.role,
        text,
        attachments: keepFiles ? atts.map(({ name, mimeType, data, text }) => ({ name, mimeType, data, text })) : undefined,
      };
    });
}

export async function streamChat(
  messages: Msg[], opts: ChatOpts, onDelta: (t: string) => void, onMeta: (model: string) => void, signal: AbortSignal,
): Promise<string | null> {
  const res = await fetch('/api/chat', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: prepareHistory(messages), ...opts }),
  });
  if (!res.ok || !res.body) {
    const j = await res.json().catch(() => ({}));
    return j.error || `Request failed (${res.status})`;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = ''; let error: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === 'delta') onDelta(ev.text);
        else if (ev.type === 'meta') onMeta(ev.model);
        else if (ev.type === 'error') error = ev.error;
      } catch { /* ignore partial */ }
    }
  }
  return error;
}

export async function generateImage(prompt: string, attachments: Attachment[]) {
  const res = await fetch('/api/image', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt, attachments: attachments.filter((a) => a.mimeType.startsWith('image/')).map(({ name, mimeType, data }) => ({ name, mimeType, data })) }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Image request failed (${res.status})`);
  return j as { images: GenImage[]; caption: string; model: string };
}

export function download(name: string, mime: string, content: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
