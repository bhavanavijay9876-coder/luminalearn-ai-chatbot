# LuminaLearn — Education & Learning AI Chatbot

A modern, responsive **Education & Learning** AI tutor web application powered by **FastAPI**, **async/await**, and the **OpenRouter API**.

## Features

- **Domain-Focused AI Tutor**: Specializes exclusively in Education & Learning (Mathematics, Science, Computer Science, History, Literature, Languages, Study Skills, and Exam Prep). Politely redirects off-topic questions.
- **Study Modes**: Switch between **Beginner**, **Step-by-Step**, and **Quiz Me** tutoring styles right inside the chat workspace.
- **Modern Academic UI**: Warm ivory, deep academic navy, library teal, and scholar amber theme with custom inline SVG illustrations.
- **Rich Chat Experience**:
  - Persistent chat history (`localStorage`)
  - User & AI tutor avatars with timestamps
  - Typing indicator animation & send button loading spinner
  - Auto-scroll, `Enter` to send (`Shift+Enter` for newline)
  - Copy Response button with instant feedback
  - Clear Chat with inline confirmation
  - Markdown-formatted tutor explanations (bold, lists, inline code, code blocks)
  - Fully mobile-responsive layout
- **Robust Async Backend**: Shared `httpx.AsyncClient`, Pydantic validation, strict `.env` secret handling, and clear JSON error messages for missing keys, rate limits, timeouts, and network errors.

## Project Structure

```text
chatbot/
├── app.py              # Async FastAPI backend & OpenRouter integration
├── templates/
│   └── index.html      # Responsive Education UI template
├── static/
│   ├── style.css       # Academic design system & animations
│   └── script.js       # Chat state, formatting, & /chat API client
├── .env                # Secret API key & model configuration (never commit!)
├── .gitignore          # Protects .env and caches from Git
├── requirements.txt    # Essential Python dependencies
└── README.md           # Project setup guide
```

## Quick Start

### 1. Create a virtual environment (recommended)

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

### 2. Install dependencies

```powershell
pip install -r requirements.txt
```

### 3. Add your OpenRouter API key

1. Sign up and create an API key at [openrouter.ai/keys](https://openrouter.ai/keys).
2. Open `.env` and replace the placeholder:

```env
OPENROUTER_API_KEY=sk-or-v1-your-actual-key-here
OPENROUTER_MODEL=openrouter/free
```

> `openrouter/free` automatically routes to an available free model on OpenRouter. If you have credits and prefer a specific model (such as `openai/gpt-4o-mini`), simply update `OPENROUTER_MODEL`.

### 4. Run the server

```powershell
python app.py
```

Or with Uvicorn directly:

```powershell
uvicorn app:app --reload
```

### 5. Open in your browser

Visit **[http://127.0.0.1:8000](http://127.0.0.1:8000)** to start learning with LuminaLearn!

## API Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Serves the LuminaLearn web interface |
| `GET` | `/health` | Returns server status, domain, and whether `.env` is configured |
| `POST` | `/chat` | Accepts JSON `{ "message": "...", "history": [...], "study_mode": "beginner" }` and returns `{ "reply": "...", "model": "...", "domain": "Education & Learning", "timestamp": "..." }` |

Interactive API docs are also automatically available at [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs).

## Deploy Live on Render

This repository includes [render.yaml](render.yaml) for easy cloud hosting:

1. Push/connect this repository in [Render](https://render.com) via **New → Blueprint**.
2. When prompted for `OPENROUTER_API_KEY`, paste your key from [openrouter.ai/keys](https://openrouter.ai/keys).
3. Deploy — Render will install `requirements.txt`, run `uvicorn app:app --host 0.0.0.0 --port $PORT`, and monitor `/health`.

## Security Notes

- Never commit `.env` or share your `OPENROUTER_API_KEY` publicly. Use `.env.example` as a template.
- All user input and AI responses are safely HTML-escaped before rendering in the browser.
