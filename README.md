# Gemini Chat

A lightweight, full-stack AI chatbot built with **Flask**, **vanilla HTML/CSS/JavaScript**, and the **official Google GenAI SDK (`google-genai`)**. Designed for clarity, security, and a calm reading experience without unnecessary frameworks, databases, or external frontend dependencies.

## Features

- AI responses powered by Google Gemini via the official `google-genai` SDK
- Session-scoped conversation memory (multi-turn context cleared on refresh or **New Chat**)
- Clean, responsive desktop and mobile UI with warm neutral styling
- Zero-dependency Markdown renderer (headings, bold/italic, lists, tables, blockquotes, links, inline code, and fenced code blocks)
- One-click **Copy** for both full responses and individual code blocks
- Loading indicator, auto-scrolling, and auto-growing message composer
- Keyboard shortcuts (`Enter` to send, `Shift + Enter` for a new line)
- Duplicate-submission and mid-request **New Chat** race-condition protection
- Input validation, payload caps, XSS-safe rendering, HTTP security headers (including CSP), and user-friendly API error handling
- Secure API key management using `.env` and `.gitignore`

## Architecture

```text
Browser (HTML / CSS / JS)
   │
   ├── GET /             ──▶ Flask (app.py) serves templates/index.html
   └── POST /api/chat    ──▶ Flask validates input & history, attaches API key
                                 │
                                 └──▶ Official google-genai SDK ──▶ Google Gemini API
```

Keeping all Gemini calls on the Flask backend ensures your `GEMINI_API_KEY` is never exposed to browser DevTools.

## Project Structure

```text
chatbot/
├── app.py                  # Flask server, /api/chat endpoint, validation, Gemini calls
├── .env                    # Local secrets (ignored by Git)
├── .env.example            # Safe environment variable template
├── .gitignore              # Excludes .env, venv/, __pycache__/
├── requirements.txt        # Direct Python dependencies
├── README.md               # Project documentation
├── templates/
│   └── index.html          # Semantic chat UI markup
└── static/
    ├── css/
    │   └── style.css       # Editorial, responsive styling
    └── js/
        └── script.js       # Fetch API, memory, Markdown renderer, UI behavior
```

## Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript
- **Backend:** Python 3.11+, Flask
- **AI Integration:** Google Gemini API via `google-genai`
- **Config & Secrets:** `python-dotenv` + `.env`

## Setup and Running Locally

1. **Clone or open the project folder:**
   ```powershell
   cd chatbot
   ```

2. **Create and activate a Python virtual environment:**
   ```powershell
   python -m venv venv
   .\venv\Scripts\Activate.ps1
   ```
   *(On macOS/Linux: `source venv/bin/activate`)*

3. **Install dependencies:**
   ```powershell
   pip install -r requirements.txt
   ```

4. **Configure environment variables:**
   - Copy `.env.example` to `.env` (if `.env` doesn't already exist).
   - Get a key from [Google AI Studio](https://aistudio.google.com/apikey).
   - Add it to `.env`:
     ```env
     GEMINI_API_KEY=your_real_api_key_here
     GEMINI_MODEL=gemini-3.8-flash
     ```
   - Optional: set `FLASK_DEBUG=true` only while actively debugging locally (defaults to `false`).

5. **Run the server:**
   ```powershell
   python app.py
   ```
   Open [http://127.0.0.1:5000](http://127.0.0.1:5000) in your browser.

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `GEMINI_API_KEY` | Yes | — | Your Google AI Studio API key |
| `GEMINI_MODEL` | No | `gemini-3.8-flash` | Gemini model ID used for generation |
| `FLASK_DEBUG` | No | `false` | Enables Flask auto-reload/debugger when set to `true` |

## Security Practices

- **No exposed secrets:** `.env` is excluded via `.gitignore`; Gemini is only called from Flask.
- **XSS protection:** User/error messages use `textContent`; assistant Markdown escapes all HTML first and allows only `http://` and `https://` links.
- **Security headers:** `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy`.
- **Input & payload limits:** Messages capped at 8,000 characters, history capped at the last 40 valid turns, and HTTP payloads capped at 1 MB.
- **Safe error reporting:** Detailed errors stay in server logs; the browser receives clean messages.

## Troubleshooting

- **"Invalid or unauthorized Gemini API key"** — confirm `GEMINI_API_KEY` in `.env` has no extra quotes or spaces.
- **"Configured Gemini model was not found"** — update `GEMINI_MODEL` in `.env` to a model enabled for your account (e.g., `gemini-helium` or `gemini-3.5-flash-lite`).
- **"Rate limit reached"** — pause briefly before sending another message.
- **Changes to CSS/JS don't appear** — hard-refresh with `Ctrl + Shift + R`.

## Future Improvements

- Stream responses token-by-token (Server-Sent Events) for faster perceived latency
- Persist chat history in SQLite with a conversation sidebar
- Add a system instruction selector (e.g., concise tutor vs. code reviewer)
- Add automated tests with `pytest` and a CI check
- Add per-IP rate limiting (e.g., `Flask-Limiter`) before exposing publicly
