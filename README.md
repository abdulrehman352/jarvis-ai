# JARVIS AI

React 19 + Vite + Tailwind 4 + Express + Gemini (`@google/genai`).

## Run
1. Open the `.env` file and paste your key:  `GEMINI_API_KEY=your_key_here`
   (get one at https://aistudio.google.com/apikey)
2. `npm install`
3. `npm run dev`  → http://localhost:3000

Production: `npm run build && npm start`

## New features
- **File attachments** — 📎 Attach button, drag & drop, or paste (Ctrl+V). Images, PDF, audio, and text/code files (txt, md, csv, json, js, py, ...). Gemini analyzes them with your question. Up to 6 files, 15 MB each.
- **Image generation** — click **Image** (or type `/image your prompt`) and send. Attach a picture first to edit it instead. Uses `JARVIS_MODEL_IMAGE` (default `gemini-2.5-flash-image`). Generated images have a Save button.

The API key stays on the server (`.env`), never in the browser.
Models can be changed in `.env` (`JARVIS_MODEL_FAST`, `JARVIS_MODEL_DEEP`, `JARVIS_MODEL_IMAGE`).
