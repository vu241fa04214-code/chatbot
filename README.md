# Gemini Chat

A minimal, responsive web chatbot built with **Flask**, vanilla **HTML/CSS/JavaScript**, and the official **Google GenAI Python SDK**.

## Features

- Live **streaming responses** powered by the Google Gemini API (`google-genai`)
- **Stop generating** button to abort responses mid-stream cleanly
- **Light and dark themes** with `localStorage` persistence and OS preference detection
- Per-session conversation memory (follow-up questions supported within the current session)
- **New chat** button that resets server-side session history
- Clickable **starter prompt chips** on the welcome screen
- Safe, zero-dependency Markdown rendering (headings, bold, italic, lists, blockquotes, inline code, framed code blocks with language headers, and safe `http`/`https` links)
- **Copy** button for full assistant replies and **per-block Copy** buttons inside code blocks
- Keyboard shortcuts: `Enter` to send, `Shift + Enter` for a new line
- Subtle loading indicator, duplicate-submission protection, auto-growing input, and smart auto-scrolling
- Clean, responsive desktop and mobile interface
- Input validation, safe error handling, baseline security headers, and `.env`-based API key management

## Tech Stack

- **Frontend:** HTML, CSS, JavaScript (Fetch API + ReadableStream)
- **Backend:** Python 3, Flask
- **AI SDK:** `google-genai` (official Google GenAI SDK)
- **Configuration:** `python-dotenv`

## Project Structure

```text
chatbot/
├── app.py                  # Flask server, routes, streaming, session memory
├── .env                    # Local secrets (ignored by Git)
├── .env.example            # Safe template for environment variables
├── .gitignore              # Git ignore rules (.env, .venv/, __pycache__/)
├── requirements.txt        # Direct Python dependencies
├── README.md               # Project documentation
├── templates/
│   └── index.html          # Semantic HTML page structure
└── static/
    ├── css/
    │   └── style.css       # Light/dark theme & responsive styling
    └── js/
        └── script.js       # Streaming, Stop button, Markdown parser, UX
```

## Setup and Installation

### 1. Create and activate a virtual environment

**Windows (PowerShell):**
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

**Windows (Command Prompt):**
```cmd
python -m venv .venv
.venv\Scripts\activate.bat
```

### 2. Install dependencies

```cmd
pip install -r requirements.txt
```

### 3. Configure environment variables

Copy `.env.example` to `.env` and add your Gemini API key from [Google AI Studio](https://aistudio.google.com/):

```text
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
```

Optional environment variables:
- `FLASK_SECRET_KEY`: custom secret string for signing session cookies (otherwise a random key is generated on startup).
- `FLASK_DEBUG`: set to `true` only for local development auto-reload (defaults to `false`).

### 4. Run the application

```cmd
python app.py
```

Open `http://127.0.0.1:5000` in your browser.

## API Endpoints

- `GET /` — serves `templates/index.html`
- `POST /chat/stream` — streams Gemini's reply incrementally as NDJSON (`{"delta": "..."}`, `{"done": true}`, or `{"error": "..."}`)
- `POST /chat` — non-streaming chat endpoint accepting `{"message": "..."}` and returning `{"reply": "..."}`
- `POST /reset` — clears the current session's in-memory conversation history

## Security Notes

- Never commit `.env` or share your `GEMINI_API_KEY` publicly.
- The Gemini API is called exclusively from the Flask backend, keeping the key out of browser JavaScript.
- Raw HTML is escaped before Markdown formatting to prevent XSS.
- Conversation history is stored temporarily in server memory and resets when starting a new chat or restarting the server.
- Note: Flask's built-in development server is for local use only. For public hosting, run behind a production WSGI server such as Gunicorn (Linux) or Waitress (Windows).

## Troubleshooting

- **`ModuleNotFoundError`:** confirm your `.venv` virtual environment is active before running `python app.py`.
- **Invalid API key error:** verify `GEMINI_API_KEY` in `.env` has no extra quotes or spaces.
- **Model not found (`404`):** check `GEMINI_MODEL` in `.env` has no spaces and matches a model enabled for your API key.
- **Temporarily busy (`503`):** switch `GEMINI_MODEL` to `gemini-3.5-flash-lite` in `.env` and restart Flask.
- **Rate limit (`429`):** wait briefly before sending another request on the free tier.
