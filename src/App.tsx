import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, Search as SearchIcon, Brain, Settings, Mic, Send, Globe, Sun, Moon, PanelRight, Menu, Copy, Trash2,
  Paperclip, ImagePlus, X, FileText, Download, FileDown, Square, ArrowUpRight, Sparkles, Check,
} from 'lucide-react';
import {
  Attachment, Conversation, Msg, MAX_FILES, dataUrl, dbGet, dbSet, detectLang, download, fileToAttachment,
  generateImage, streamChat, uid,
} from './lib';

const newConv = (): Conversation => ({ id: uid(), title: 'New Conversation', topic: 'General Conversation', messages: [], updated: Date.now() });
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const STARTERS = [
  { tag: 'Black Holes', title: 'Black holes & event horizons', desc: 'Dive straight into astrophysics in plain language.', prompt: 'Explain black holes and event horizons in plain language' },
  { tag: 'Cricket Tactics', title: 'T20 death-bowling tactics', desc: 'Discuss match strategy in Roman Urdu or English.', prompt: 'T20 death overs mein bowling tactics samjhao' },
  { tag: 'Prompt Engineering', title: 'Practical prompt craft', desc: 'Code-switched breakdown with zero fluff.', prompt: 'Give me practical prompt engineering tips' },
];

function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none">
      <circle cx="24" cy="24" r="21" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="4 3" opacity=".7" />
      <circle cx="24" cy="24" r="15" stroke="var(--accent)" strokeWidth="1.5" opacity=".85" />
      <circle cx="24" cy="24" r="8" fill="var(--accent)" opacity=".25" />
      <circle cx="24" cy="24" r="5" fill="var(--accent)" />
    </svg>
  );
}

export default function App() {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [memory, setMemory] = useState<string[]>([]);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [mode, setMode] = useState<'auto' | 'fast' | 'deep'>('auto');
  const [lang, setLang] = useState('Auto');
  const [tone, setTone] = useState('Friendly');
  const [depth, setDepth] = useState('Balanced');
  const [search, setSearch] = useState(false);
  const [imageMode, setImageMode] = useState(false);
  const [pending, setPending] = useState<Attachment[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCtx, setShowCtx] = useState(window.innerWidth > 1100);
  const [sideOpen, setSideOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [dragging, setDragging] = useState(false);
  const [recording, setRecording] = useState(false);
  const [copiedId, setCopiedId] = useState('');

  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<any>(null);

  /* ---------- load / persist ---------- */
  useEffect(() => {
    (async () => {
      try {
        const s = JSON.parse(localStorage.getItem('jarvis_settings_v1') || '{}');
        if (s.theme === 'light' || s.theme === 'dark') setTheme(s.theme);
        if (s.mode) setMode(s.mode); if (s.tone) setTone(s.tone); if (s.depth) setDepth(s.depth); if (s.lang) setLang(s.lang);
      } catch { /* ignore */ }
      const saved = await dbGet<Conversation[]>('convs');
      const mem = await dbGet<string[]>('memory');
      if (mem) setMemory(mem);
      if (saved?.length) { setConvs(saved); setActiveId(saved[0].id); }
      else { const c = newConv(); setConvs([c]); setActiveId(c.id); }
      setLoaded(true);
    })();
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try { localStorage.setItem('jarvis_settings_v1', JSON.stringify({ theme, mode, tone, depth, lang })); } catch { /* ignore */ }
  }, [theme, mode, tone, depth, lang]);

  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => dbSet('convs', convs), 400);
    return () => clearTimeout(t);
  }, [convs, loaded]);
  useEffect(() => { if (loaded) dbSet('memory', memory); }, [memory, loaded]);

  const active = useMemo(() => convs.find((c) => c.id === activeId) || convs[0], [convs, activeId]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [active?.messages, busy]);
  useEffect(() => {
    const el = taRef.current; if (!el) return; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [input]);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(''), 3200); return () => clearTimeout(t); } }, [toast]);

  const patchConv = useCallback((id: string, fn: (c: Conversation) => Conversation) => {
    setConvs((cs) => cs.map((c) => (c.id === id ? fn(c) : c)));
  }, []);
  const patchMsg = useCallback((cid: string, mid: string, fn: (m: Msg) => Msg) => {
    patchConv(cid, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === mid ? fn(m) : m)) }));
  }, [patchConv]);

  /* ---------- attachments ---------- */
  const addFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    const room = MAX_FILES - pending.length;
    if (room <= 0) { setToast(`You can attach up to ${MAX_FILES} files.`); return; }
    for (const f of list.slice(0, room)) {
      try { const a = await fileToAttachment(f); setPending((p) => [...p, a]); }
      catch (e: any) { setToast(e.message || 'Could not attach file'); }
    }
    if (list.length > room) setToast(`Only ${MAX_FILES} files per message — extra files were skipped.`);
  }, [pending.length]);

  const onPaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files || []);
    if (files.length) { e.preventDefault(); addFiles(files); }
  };

  /* ---------- sending ---------- */
  const send = async (override?: string) => {
    if (!active || busy) return;
    let text = (override ?? input).trim();
    const files = pending;
    if (!text && !files.length) return;

    let wantImage = imageMode;
    if (/^\/image\s+/i.test(text)) { wantImage = true; text = text.replace(/^\/image\s+/i, '').trim(); }
    if (/^\/new\b/i.test(text)) { newChat(); setInput(''); return; }
    if (wantImage && !text) { setToast('Write a prompt describing the image you want.'); return; }

    const cid = active.id;
    const userMsg: Msg = { id: uid(), role: 'user', text, ts: Date.now(), attachments: files.length ? files : undefined, kind: wantImage ? 'image' : 'chat' };
    const botId = uid();
    const botMsg: Msg = { id: botId, role: 'assistant', text: '', ts: Date.now(), kind: wantImage ? 'image' : 'chat' };
    const history = [...active.messages, userMsg];

    patchConv(cid, (c) => ({
      ...c, updated: Date.now(),
      title: c.messages.length ? c.title : (text || files[0]?.name || 'New Conversation').slice(0, 40),
      topic: c.messages.length ? c.topic : (text || files[0]?.name || 'General Conversation').split(/\s+/).slice(0, 3).join(' '),
      messages: [...c.messages, userMsg, botMsg],
    }));
    setInput(''); setPending([]); setBusy(true);

    if (/(remember|yaad rakho|yaad rakhna)/i.test(text) && !wantImage) {
      const fact = text.replace(/\b(please|remember( this| that)?|yaad rakho|yaad rakhna)\b[:,]?/gi, '').trim();
      if (fact) setMemory((m) => (m.includes(fact) ? m : [...m, fact]));
    }

    const ctrl = new AbortController(); abortRef.current = ctrl;
    try {
      if (wantImage) {
        const r = await generateImage(text, files);
        patchMsg(cid, botId, (m) => ({ ...m, images: r.images, text: r.caption, model: r.model }));
      } else {
        const langHint = lang !== 'Auto' ? ` Always reply in ${lang}.` : '';
        const err = await streamChat(
          history,
          { mode, tone: tone + langHint, depth, memory, search },
          (d) => patchMsg(cid, botId, (m) => ({ ...m, text: m.text + d })),
          (model) => patchMsg(cid, botId, (m) => ({ ...m, model })),
          ctrl.signal,
        );
        if (err) patchMsg(cid, botId, (m) => (m.text ? { ...m, text: m.text + '\n\n⚠ ' + err } : { ...m, text: err, error: true }));
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') patchMsg(cid, botId, (m) => ({ ...m, text: e?.message || 'Something went wrong.', error: true }));
    } finally { setBusy(false); abortRef.current = null; }
  };

  const stop = () => abortRef.current?.abort();

  /* ---------- conversations ---------- */
  function newChat() {
    if (active && !active.messages.length) { setSideOpen(false); return; }
    const c = newConv(); setConvs((cs) => [c, ...cs]); setActiveId(c.id); setSideOpen(false); setPending([]);
  }
  const delConv = (id: string) => {
    setConvs((cs) => {
      const rest = cs.filter((c) => c.id !== id);
      if (!rest.length) { const c = newConv(); setActiveId(c.id); return [c]; }
      if (id === activeId) setActiveId(rest[0].id);
      return rest;
    });
  };
  const delMsg = (mid: string) => active && patchConv(active.id, (c) => ({ ...c, messages: c.messages.filter((m) => m.id !== mid) }));
  const copy = async (m: Msg) => { await navigator.clipboard?.writeText(m.text).catch(() => {}); setCopiedId(m.id); setTimeout(() => setCopiedId(''), 1200); };
  const regenerate = () => {
    if (!active || busy) return;
    const msgs = [...active.messages]; while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop();
    const lastUser = msgs[msgs.length - 1]; if (!lastUser) return;
    patchConv(active.id, (c) => ({ ...c, messages: msgs.slice(0, -1) }));
    setPending(lastUser.attachments || []); setImageMode(lastUser.kind === 'image');
    setTimeout(() => send(lastUser.text), 0);
  };

  /* ---------- voice ---------- */
  const toggleMic = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setToast('Voice input is not supported in this browser.'); return; }
    if (recording) { recRef.current?.stop(); return; }
    const r = new SR(); recRef.current = r;
    r.lang = lang === 'Urdu' ? 'ur-PK' : navigator.language || 'en-US'; r.interimResults = false;
    r.onresult = (e: any) => setInput((v) => (v ? v + ' ' : '') + e.results[0][0].transcript);
    r.onend = () => setRecording(false); r.onerror = () => setRecording(false);
    r.start(); setRecording(true);
  };

  /* ---------- export ---------- */
  const exportMd = () => active && download(`${active.title}.md`, 'text/markdown',
    active.messages.map((m) => `**${m.role === 'user' ? 'You' : 'JARVIS'}** (${time(m.ts)})\n\n${m.text}${m.images?.length ? '\n\n[generated image]' : ''}`).join('\n\n---\n\n'));
  const exportJson = () => active && download(`${active.title}.json`, 'application/json',
    JSON.stringify({ ...active, messages: active.messages.map((m) => ({ ...m, images: m.images?.map(() => '[image]'), attachments: m.attachments?.map((a) => ({ name: a.name, mimeType: a.mimeType })) })) }, null, 2));

  const lastUserText = [...(active?.messages || [])].reverse().find((m) => m.role === 'user')?.text || '';
  const detected = detectLang(lastUserText);
  const filtered = convs.filter((c) => !query || c.title.toLowerCase().includes(query.toLowerCase()));
  const canSend = !busy && (input.trim().length > 0 || pending.length > 0);

  if (!loaded || !active) return null;

  return (
    <div className="app"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
      {dragging && <div className="drop">Drop files here to attach</div>}

      {/* ---------- sidebar ---------- */}
      <aside className={`sidebar ${sideOpen ? 'open' : ''}`}>
        <button className="btn-new" onClick={newChat}><Plus size={16} /> New Chat</button>
        <label className="search"><SearchIcon size={16} /><input placeholder="Search conversations..." value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <div className="side-title">Conversations</div>
        <div className="conv-list">
          {filtered.map((c) => (
            <button key={c.id} className={`conv ${c.id === active.id ? 'active' : ''}`} onClick={() => { setActiveId(c.id); setSideOpen(false); }}>
              <b>{c.title}</b><small>{c.topic} · {c.messages.length} msgs</small>
              <span className="del" role="button" onClick={(e) => { e.stopPropagation(); delConv(c.id); }}><Trash2 size={14} /></span>
            </button>
          ))}
        </div>
        <div className="side-foot">
          <button className="side-link" onClick={() => setShowCtx(true)}><Brain size={18} /> Memory <span className="n">{memory.length}</span></button>
          <button className="side-link" onClick={() => setSettingsOpen(true)}><Settings size={18} /> Settings</button>
          <div className="model-line mono"><span>{mode === 'deep' ? 'deep' : 'fast'} model</span><span>Online</span></div>
        </div>
      </aside>

      {/* ---------- main ---------- */}
      <main className="main">
        <header className="header">
          <button className="icon-btn menu-btn" onClick={() => setSideOpen((v) => !v)}><Menu size={18} /></button>
          <div className="logo"><Logo /><b>JARVIS AI</b><span className="online">· Online</span></div>
          <div className="topic">Topic: <b>{active.topic}</b></div>
          <div className="spacer" />
          <select className="sel" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
            <option>Auto</option><option>English</option><option>Urdu</option><option>Roman Urdu</option>
          </select>
          <div className="seg">
            {(['auto', 'fast', 'deep'] as const).map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{m[0].toUpperCase() + m.slice(1)}</button>
            ))}
          </div>
          <button className="icon-btn" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label="Theme">{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>
          <button className={`ctx-btn ${showCtx ? 'on' : ''}`} onClick={() => setShowCtx((v) => !v)}><PanelRight size={17} /><span>Context</span></button>
        </header>

        <section className="chat">
          <div className="chat-inner">
            {!active.messages.length && (
              <div className="empty">
                <div style={{ display: 'inline-block' }}><Logo size={110} /></div>
                <h1>{greeting()}. Start any thread — I will match your language and pace.</h1>
                <p>Calm bilingual intelligence in English, Urdu, and Roman Urdu</p>
                <div className="cards">
                  {STARTERS.map((s) => (
                    <button key={s.tag} className="card" onClick={() => send(s.prompt)}>
                      <small>{s.tag}<ArrowUpRight size={14} /></small><b>{s.title}</b><span>{s.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {active.messages.map((m, i) => {
              const rtl = /[\u0600-\u06FF]/.test(m.text);
              const isLast = i === active.messages.length - 1;
              const thinking = m.role === 'assistant' && !m.text && !m.images?.length && busy && isLast;
              return (
                <div key={m.id} className={`row ${m.role === 'user' ? 'user' : 'bot'}`}>
                  <div className={`bubble ${m.error ? 'err' : ''} ${rtl ? 'rtl' : ''}`}>
                    {!!m.attachments?.length && (
                      <div className="att-grid">
                        {m.attachments.map((a) => a.mimeType.startsWith('image/')
                          ? <img key={a.id} className="att-img" src={dataUrl(a)} alt={a.name} />
                          : <div key={a.id} className="file-chip"><FileText size={16} /><span>{a.name}</span></div>)}
                      </div>
                    )}
                    {m.images?.map((im, k) => (
                      <div key={k} className="gen-img-wrap">
                        <img className="gen-img" src={dataUrl(im)} alt="Generated" />
                        <a className="dl" href={dataUrl(im)} download={`jarvis-image-${k + 1}.${im.mimeType.split('/')[1] || 'png'}`}><Download size={13} /> Save</a>
                      </div>
                    ))}
                    {thinking ? <span className="typing"><i /><i /><i /></span> : m.text}
                  </div>
                  <div className="meta">
                    <span>{time(m.ts)}</span>
                    {m.role === 'assistant' && m.model && <><span>·</span><span className="mono">{m.model}</span></>}
                  </div>
                  {!thinking && (
                    <div className="actions">
                      {!!m.text && <button title="Copy" onClick={() => copy(m)}>{copiedId === m.id ? <Check size={14} /> : <Copy size={14} />}</button>}
                      {m.role === 'assistant' && isLast && !busy && <button title="Regenerate" onClick={regenerate}><Sparkles size={14} /></button>}
                      <button title="Delete" onClick={() => delMsg(m.id)}><Trash2 size={14} /></button>
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={endRef} />
          </div>
        </section>

        {/* ---------- composer ---------- */}
        <div className="composer-wrap">
          {imageMode && <div className="mode-note"><ImagePlus size={14} /> Image mode — describe the image you want (attach a picture to edit it).</div>}
          <div className="composer">
            {!!pending.length && (
              <div className="pending">
                {pending.map((a) => (
                  <div key={a.id} className="pend">
                    {a.mimeType.startsWith('image/') ? <img src={dataUrl(a)} alt={a.name} /> : <div className="file-chip"><FileText size={16} /><span>{a.name}</span></div>}
                    <button className="x" onClick={() => setPending((p) => p.filter((x) => x.id !== a.id))}><X size={12} /></button>
                  </div>
                ))}
              </div>
            )}
            <textarea ref={taRef} rows={1} value={input} onPaste={onPaste}
              placeholder={imageMode ? 'Describe the image to generate...' : 'Message JARVIS AI in English, Urdu, or Roman Urdu... (type / for commands)'}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
            <div className="composer-bar">
              <select className="sel" value={tone} onChange={(e) => setTone(e.target.value)}>
                <option>Friendly</option><option>Professional</option><option>Concise</option><option>Playful</option>
              </select>
              <select className="sel" value={depth} onChange={(e) => setDepth(e.target.value)}>
                <option>Balanced</option><option>Brief</option><option>Detailed</option>
              </select>
              <button className={`pill ${search ? 'on' : ''}`} onClick={() => setSearch((v) => !v)}><Globe size={15} /> Search</button>
              <button className="pill" title="Attach images or files" onClick={() => fileRef.current?.click()}><Paperclip size={15} /> <span className="hide-m">Attach</span></button>
              <button className={`pill ${imageMode ? 'on' : ''}`} title="Generate an image" onClick={() => setImageMode((v) => !v)}><ImagePlus size={15} /> <span className="hide-m">Image</span></button>
              <input ref={fileRef} type="file" multiple hidden accept="image/*,application/pdf,audio/*,text/*,.md,.csv,.json,.js,.jsx,.ts,.tsx,.py,.html,.css,.xml,.yaml,.yml,.sql,.log"
                onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
              <div className="spacer" />
              <button className={`mic ${recording ? 'rec' : ''}`} onClick={toggleMic} aria-label="Voice"><Mic size={18} /></button>
              {busy
                ? <button className="send" onClick={stop} aria-label="Stop"><Square size={16} /></button>
                : <button className="send" disabled={!canSend} onClick={() => send()} aria-label="Send"><Send size={18} /></button>}
            </div>
          </div>
        </div>
      </main>

      {/* ---------- context panel ---------- */}
      {showCtx && (
        <aside className="ctx">
          <div><div className="lbl">Active topic</div><div className="val">{active.topic}</div></div>
          <hr />
          <div>
            <div className="lbl">Detected language</div><div className="val">{detected.label}</div>
            <div className="lbl" style={{ justifyContent: 'flex-start', gap: 8, marginTop: 8 }}><Sparkles size={14} color="var(--accent)" /> Mode: {mode} · <Globe size={14} color="var(--accent)" /> {search ? 'Web search on' : 'Context only'}</div>
          </div>
          <hr />
          <div>
            <div className="lbl"><span>Saved memory</span>{!!memory.length && <button style={{ border: 0, background: 'none', color: 'var(--accent)' }} onClick={() => setMemory([])}>Clear</button>}</div>
            {memory.length
              ? memory.map((m, i) => <div className="mem-item" key={i}><span>{m}</span><button onClick={() => setMemory((x) => x.filter((_, j) => j !== i))}><X size={14} /></button></div>)
              : <div className="lbl" style={{ marginTop: 8 }}>Nothing saved yet. Say "remember this" or "yaad rakho" anytime.</div>}
          </div>
          <div className="spacer" />
          <button className="big-btn" onClick={exportMd}><FileText size={16} /> Export Markdown</button>
          <button className="big-btn" onClick={exportJson}><FileDown size={16} /> Export JSON</button>
        </aside>
      )}

      {settingsOpen && (
        <div className="modal-bg" onClick={() => setSettingsOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Settings</h3>
            <div className="lbl" style={{ marginBottom: 6 }}>Theme</div>
            <div className="seg" style={{ width: 'fit-content', marginBottom: 16 }}>
              {(['dark', 'light'] as const).map((t) => <button key={t} className={theme === t ? 'on' : ''} onClick={() => setTheme(t)}>{t}</button>)}
            </div>
            <button className="big-btn" style={{ width: '100%' }} onClick={() => { if (confirm('Delete all conversations and memory?')) { const c = newConv(); setConvs([c]); setActiveId(c.id); setMemory([]); setSettingsOpen(false); } }}>
              <Trash2 size={16} /> Clear all data
            </button>
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
