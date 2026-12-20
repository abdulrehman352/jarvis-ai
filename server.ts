import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const MODEL_FAST = process.env.JARVIS_MODEL_FAST || 'gemini-2.5-flash';
const MODEL_DEEP = process.env.JARVIS_MODEL_DEEP || 'gemini-2.5-pro';
const MODEL_IMAGE = process.env.JARVIS_MODEL_IMAGE || 'gemini-2.5-flash-image';

const app = express();
app.use(express.json({ limit: '40mb' }));

function getClient() {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  const baseUrl = process.env.GEMINI_BASE_URL?.trim(); // optional (proxy / testing)
  return new GoogleGenAI({ apiKey: key, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
}

const NO_KEY = 'GEMINI_API_KEY is not set. Add it to the .env file and restart the server.';

type Attachment = { name: string; mimeType: string; data?: string; text?: string };
type ClientMessage = { role: 'user' | 'assistant'; text: string; attachments?: Attachment[] };

function toParts(m: ClientMessage) {
  const parts: any[] = [];
  for (const a of m.attachments || []) {
    if (a.text !== undefined) {
      parts.push({ text: `[Attached file: ${a.name}]\n${a.text}\n[End of file]` });
    } else if (a.data) {
      parts.push({ inlineData: { mimeType: a.mimeType, data: a.data } });
    }
  }
  parts.push({ text: m.text || (parts.length ? 'Please analyze the attached file(s).' : ' ') });
  return parts;
}

function buildSystem(opts: { tone?: string; depth?: string; memory?: string[]; language?: string }) {
  const lines = [
    'You are JARVIS AI, a calm, emotionally intelligent bilingual assistant fluent in English, Urdu and Roman Urdu.',
    'Reply in the same language and script the user writes in. Keep continuity with the current topic.',
    'When the user attaches images or files, analyze them carefully and answer based on their actual content.',
  ];
  if (opts.tone) lines.push(`Tone: ${opts.tone}.`);
  if (opts.depth) lines.push(`Answer style: ${opts.depth}.`);
  if (opts.memory?.length) lines.push(`Things you know about the user:\n- ${opts.memory.join('\n- ')}`);
  return lines.join('\n');
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, hasKey: !!process.env.GEMINI_API_KEY?.trim(), models: { fast: MODEL_FAST, deep: MODEL_DEEP, image: MODEL_IMAGE } });
});

// Streaming chat (newline-delimited JSON). Supports image / document attachments.
app.post('/api/chat', async (req, res) => {
  const ai = getClient();
  if (!ai) return res.status(400).json({ error: NO_KEY });

  const { messages, mode, tone, depth, memory, search } = req.body as {
    messages: ClientMessage[]; mode?: 'auto' | 'fast' | 'deep'; tone?: string; depth?: string; memory?: string[]; search?: boolean;
  };
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'No messages.' });

  const last = messages[messages.length - 1];
  const heavy = (last.attachments?.length || 0) > 0 || (last.text?.length || 0) > 400;
  const model = mode === 'deep' ? MODEL_DEEP : mode === 'fast' ? MODEL_FAST : heavy ? MODEL_DEEP : MODEL_FAST;

  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toParts(m) }));

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  res.write(JSON.stringify({ type: 'meta', model }) + '\n');

  try {
    const stream = await ai.models.generateContentStream({
      model,
      contents,
      config: {
        systemInstruction: buildSystem({ tone, depth, memory }),
        ...(search ? { tools: [{ googleSearch: {} }] } : {}),
      },
    });
    let any = false;
    for await (const chunk of stream) {
      const t = chunk.text;
      if (t) { any = true; res.write(JSON.stringify({ type: 'delta', text: t }) + '\n'); }
    }
    if (!any) res.write(JSON.stringify({ type: 'error', error: 'No response was received from the stream. Please try again.' }) + '\n');
    res.write(JSON.stringify({ type: 'done' }) + '\n');
  } catch (e: any) {
    res.write(JSON.stringify({ type: 'error', error: friendlyError(e) }) + '\n');
  }
  res.end();
});

// Image generation (and image editing when reference images are attached).
app.post('/api/image', async (req, res) => {
  const ai = getClient();
  if (!ai) return res.status(400).json({ error: NO_KEY });

  const { prompt, attachments } = req.body as { prompt: string; attachments?: Attachment[] };
  if (!prompt?.trim()) return res.status(400).json({ error: 'Please write a prompt for the image.' });

  try {
    const parts: any[] = [];
    for (const a of attachments || []) {
      if (a.data && a.mimeType.startsWith('image/')) parts.push({ inlineData: { mimeType: a.mimeType, data: a.data } });
    }
    parts.push({ text: prompt });

    const response = await ai.models.generateContent({
      model: MODEL_IMAGE,
      contents: [{ role: 'user', parts }],
      config: { responseModalities: ['TEXT', 'IMAGE'] },
    });

    const outParts = response.candidates?.[0]?.content?.parts || [];
    const images: { mimeType: string; data: string }[] = [];
    let caption = '';
    for (const p of outParts) {
      if (p.inlineData?.data) images.push({ mimeType: p.inlineData.mimeType || 'image/png', data: p.inlineData.data });
      else if (p.text) caption += p.text;
    }
    if (!images.length) {
      return res.status(422).json({ error: caption.trim() || 'The model did not return an image. Try rephrasing your prompt.' });
    }
    res.json({ images, caption: caption.trim(), model: MODEL_IMAGE });
  } catch (e: any) {
    res.status(500).json({ error: friendlyError(e) });
  }
});

function friendlyError(e: any): string {
  const msg = String(e?.message || e || 'Unknown error');
  if (/API key|API_KEY|permission|401|403/i.test(msg)) return 'Gemini rejected the API key. Check GEMINI_API_KEY in your .env file.';
  if (/429|quota|RESOURCE_EXHAUSTED/i.test(msg)) return 'Gemini quota/rate limit reached. Please wait a moment and try again.';
  if (/SAFETY|blocked/i.test(msg)) return 'The request was blocked by safety filters. Try rephrasing.';
  return msg.length > 300 ? msg.slice(0, 300) + '…' : msg;
}

async function start() {
  if (isProd) {
    const dist = path.resolve('dist');
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`JARVIS AI running on http://localhost:${PORT}`);
    if (!process.env.GEMINI_API_KEY?.trim()) console.log('⚠  GEMINI_API_KEY is empty — add it to .env');
  });
}
start();
