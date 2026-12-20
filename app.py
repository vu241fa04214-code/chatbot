import json
import os
import secrets
import uuid

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, session, stream_with_context
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

# Load variables from .env (override=True ensures .env takes priority over OS variables)
load_dotenv(override=True)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-helium").strip()

if not GEMINI_API_KEY or GEMINI_API_KEY == "your_gemini_api_key_here":
    raise RuntimeError("GEMINI_API_KEY is missing or still a placeholder in .env.")

if not GEMINI_MODEL or " " in GEMINI_MODEL:
    raise RuntimeError("GEMINI_MODEL in .env is empty or contains invalid spaces.")

# Initialize the official Google GenAI client once with bounded retries for faster failover
client = genai.Client(
    api_key=GEMINI_API_KEY,
    http_options=types.HttpOptions(
        timeout=30000,
        retry_options=types.HttpRetryOptions(attempts=2),
    ),
)

# Create and configure the Flask application
app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    MAX_CONTENT_LENGTH=64 * 1024,  # Reject oversized HTTP request bodies (64 KB)
)

# In-memory store: { session_id: [types.Content, ...] }
# Temporary — cleared on "New chat" or whenever the server restarts.
conversations = {}
MAX_HISTORY_MESSAGES = 40  # Keep the last 20 user/model turns
MAX_MESSAGE_LENGTH = 4000


def get_session_id():
    """Return this browser session's unique ID, creating one if needed."""
    if "sid" not in session:
        session["sid"] = uuid.uuid4().hex
    return session["sid"]


def validate_message_request():
    """Validate incoming JSON body and return (user_message, None) or (None, (msg, status))."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, ("Invalid JSON request body.", 400)

    raw_message = data.get("message")
    if not isinstance(raw_message, str):
        return None, ("Message must be text.", 400)

    user_message = raw_message.strip()
    if not user_message:
        return None, ("Message cannot be empty.", 400)

    if len(user_message) > MAX_MESSAGE_LENGTH:
        return None, (f"Message is too long (maximum {MAX_MESSAGE_LENGTH} characters).", 400)

    return user_message, None


def save_turn(sid, history, user_content, reply_text):
    """Persist a completed user/model turn and cap session history size."""
    history.append(user_content)
    history.append(
        types.Content(
            role="model",
            parts=[types.Part.from_text(text=reply_text)],
        )
    )
    if len(history) > MAX_HISTORY_MESSAGES:
        conversations[sid] = history[-MAX_HISTORY_MESSAGES:]


def map_api_error(exc):
    """Translate Gemini API errors into safe, user-friendly messages and HTTP codes."""
    code = getattr(exc, "code", None)
    details = str(exc).upper()

    if code in (401, 403) or "API_KEY_INVALID" in details or "API KEY NOT VALID" in details:
        return "The Gemini API key is invalid or unauthorized. Check GEMINI_API_KEY in .env.", 502
    if code == 429 or "RESOURCE_EXHAUSTED" in details:
        return "Rate limit reached. Please wait a moment and try again.", 429
    if code == 404:
        return "The configured Gemini model was not found. Check GEMINI_MODEL in .env.", 502
    if code == 400:
        return "The request could not be processed by Gemini. Try rephrasing your message.", 400
    if isinstance(code, int) and code >= 500:
        return "Gemini is temporarily busy. Try again or switch GEMINI_MODEL to gemini-3.5-flash-lite.", 503
    return "Failed to get a response from Gemini. Please try again.", 502


@app.after_request
def add_security_headers(response):
    """Add baseline security headers to every HTTP response."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


@app.errorhandler(413)
def handle_payload_too_large(_err):
    return jsonify({"error": "Request body is too large."}), 413


@app.route("/", methods=["GET"])
def home():
    """Serve the main chatbot webpage from templates/index.html."""
    return render_template("index.html", model_name=GEMINI_MODEL)


@app.route("/chat", methods=["POST"])
def chat():
    """Non-streaming chat endpoint: returns complete reply as JSON."""
    user_message, err = validate_message_request()
    if err:
        return jsonify({"error": err[0]}), err[1]

    sid = get_session_id()
    history = conversations.setdefault(sid, [])
    user_content = types.Content(
        role="user",
        parts=[types.Part.from_text(text=user_message)],
    )

    try:
        response = client.models.generate_content(
            model=GEMINI_MODEL,
            contents=history + [user_content],
        )
        reply_text = (response.text or "").strip()

        if not reply_text:
            return jsonify(
                {"error": "Gemini returned an empty response. Try rephrasing your prompt."}
            ), 502

        save_turn(sid, history, user_content, reply_text)
        return jsonify({"reply": reply_text})

    except genai_errors.APIError as exc:
        app.logger.warning("Gemini API error (code=%s): %s", getattr(exc, "code", None), exc)
        message, status = map_api_error(exc)
        return jsonify({"error": message}), status

    except (ConnectionError, TimeoutError, OSError, requests.RequestException) as exc:
        app.logger.warning("Network error while calling Gemini: %s", exc)
        return jsonify({"error": "Unable to reach Gemini right now. Check your internet connection."}), 503

    except Exception:
        app.logger.exception("Unexpected error in /chat")
        return jsonify({"error": "An unexpected server error occurred. Please try again."}), 500


@app.route("/chat/stream", methods=["POST"])
def chat_stream():
    """Streaming chat endpoint (NDJSON) so words appear immediately as Gemini generates them."""
    user_message, err = validate_message_request()
    if err:
        return jsonify({"error": err[0]}), err[1]

    sid = get_session_id()
    history = conversations.setdefault(sid, [])
    user_content = types.Content(
        role="user",
        parts=[types.Part.from_text(text=user_message)],
    )
    prompt_contents = history + [user_content]

    def generate():
        chunks = []
        try:
            stream = client.models.generate_content_stream(
                model=GEMINI_MODEL,
                contents=prompt_contents,
            )
            for chunk in stream:
                delta = chunk.text or ""
                if delta:
                    chunks.append(delta)
                    yield json.dumps({"delta": delta}) + "\n"

            full_reply = "".join(chunks).strip()
            if not full_reply:
                yield json.dumps(
                    {"error": "Gemini returned an empty response. Try rephrasing your prompt."}
                ) + "\n"
                return

            save_turn(sid, history, user_content, full_reply)
            yield json.dumps({"done": True}) + "\n"

        except genai_errors.APIError as exc:
            app.logger.warning("Gemini stream API error (code=%s): %s", getattr(exc, "code", None), exc)
            message, _status = map_api_error(exc)
            yield json.dumps({"error": message}) + "\n"

        except (ConnectionError, TimeoutError, OSError, requests.RequestException) as exc:
            app.logger.warning("Network error during stream: %s", exc)
            yield json.dumps(
                {"error": "Unable to reach Gemini right now. Check your internet connection."}
            ) + "\n"

        except Exception:
            app.logger.exception("Unexpected error in /chat/stream")
            yield json.dumps(
                {"error": "An unexpected server error occurred. Please try again."}
            ) + "\n"

    return Response(
        stream_with_context(generate()),
        content_type="application/x-ndjson; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.route("/reset", methods=["POST"])
def reset():
    """Clear the current session's conversation history for a new chat."""
    sid = session.get("sid")
    if sid:
        conversations.pop(sid, None)
    return jsonify({"status": "Conversation reset."})


if __name__ == "__main__":
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    app.run(debug=debug_mode)
