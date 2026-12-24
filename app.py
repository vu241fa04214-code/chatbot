import os

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from google import genai
from google.genai import errors, types

# Load environment variables from .env (GEMINI_API_KEY, GEMINI_MODEL)
load_dotenv()

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "").strip() or "gemini-3.5-flash-lite"

# Input and safety limits
MAX_MESSAGE_LENGTH = 8000
MAX_HISTORY_ITEMS = 40
MAX_HISTORY_ITEM_LENGTH = 16000
MAX_REQUEST_BYTES = 1024 * 1024  # 1 MB

# Initialize the Gemini client once when the server starts
if GEMINI_API_KEY and GEMINI_API_KEY != "your_gemini_api_key_here":
    client = genai.Client(api_key=GEMINI_API_KEY)
else:
    client = None

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_REQUEST_BYTES


@app.after_request
def add_security_headers(response):
    """Attach standard security headers to every HTTP response."""
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "style-src 'self'; "
        "script-src 'self'; "
        "img-src 'self' data:; "
        "connect-src 'self'; "
        "base-uri 'self'; "
        "frame-ancestors 'none'"
    )
    return response


@app.errorhandler(413)
def handle_payload_too_large(_error):
    return (
        jsonify(
            {
                "error": "Request is too large. Please shorten your message or start a New Chat."
            }
        ),
        413,
    )


@app.errorhandler(404)
def handle_not_found(_error):
    if request.path.startswith("/api/"):
        return jsonify({"error": "API endpoint not found."}), 404
    return "Page not found.", 404


@app.errorhandler(405)
def handle_method_not_allowed(_error):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Method not allowed for this endpoint."}), 405
    return "Method not allowed.", 405


def build_contents(history, user_message):
    """Convert validated conversation history plus the new prompt into SDK Content objects."""
    valid_turns = []

    if isinstance(history, list):
        for item in history:
            if not isinstance(item, dict):
                continue
            role = item.get("role")
            text = item.get("text")
            if role in ("user", "model") and isinstance(text, str):
                cleaned = text.strip()
                if cleaned and len(cleaned) <= MAX_HISTORY_ITEM_LENGTH:
                    valid_turns.append(
                        types.Content(
                            role=role,
                            parts=[types.Part.from_text(text=cleaned)],
                        )
                    )

    # Keep only the most recent turns to bound request size and token usage
    if len(valid_turns) > MAX_HISTORY_ITEMS:
        valid_turns = valid_turns[-MAX_HISTORY_ITEMS:]

    valid_turns.append(
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=user_message.strip())],
        )
    )
    return valid_turns


def map_api_error(error):
    """Translate Gemini API errors into safe, user-friendly messages and HTTP statuses."""
    code = getattr(error, "code", None)
    if code in (401, 403):
        return (
            "Invalid or unauthorized Gemini API key. Check GEMINI_API_KEY in your .env file.",
            502,
        )
    if code == 429:
        return (
            "Rate limit reached. Please wait a few seconds and try again.",
            429,
        )
    if code == 404:
        return (
            "Configured Gemini model was not found. Check GEMINI_MODEL in your .env file.",
            502,
        )
    if code == 400:
        return (
            "Gemini could not process this request. Please check your input or API key.",
            400,
        )
    return (
        "The Gemini service returned an error. Please try again shortly.",
        502,
    )


@app.route("/", methods=["GET"])
def home():
    """Serve the chatbot HTML page from templates/index.html."""
    return render_template("index.html")


@app.route("/api/chat", methods=["POST"])
def chat():
    """Receive a message and session history as JSON, send to Gemini, and return the reply."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400

    user_message = data.get("message", "")
    history = data.get("history", [])

    if not isinstance(user_message, str) or not user_message.strip():
        return jsonify({"error": "Message cannot be empty."}), 400

    if len(user_message.strip()) > MAX_MESSAGE_LENGTH:
        return (
            jsonify(
                {
                    "error": f"Message is too long. Please keep it under {MAX_MESSAGE_LENGTH} characters."
                }
            ),
            400,
        )

    if client is None:
        return (
            jsonify({"error": "GEMINI_API_KEY is missing or not configured in .env."}),
            500,
        )

    contents = build_contents(history, user_message)

    try:
        response = client.models.generate_content(
            model=GEMINI_MODEL,
            contents=contents,
        )
        reply = (response.text or "").strip()
        if not reply:
            return (
                jsonify(
                    {
                        "error": "Gemini returned an empty response. Please try rephrasing your message."
                    }
                ),
                502,
            )
        return jsonify({"reply": reply}), 200
    except errors.APIError as err:
        app.logger.warning(
            "Gemini APIError (code=%s): %s",
            getattr(err, "code", None),
            getattr(err, "message", str(err)),
        )
        message, status = map_api_error(err)
        return jsonify({"error": message}), status
    except (ConnectionError, TimeoutError, OSError):
        app.logger.exception("Network error while contacting Gemini")
        return (
            jsonify(
                {
                    "error": "Could not connect to Gemini. Check your internet connection and try again."
                }
            ),
            503,
        )
    except Exception:
        app.logger.exception("Unexpected error in /api/chat")
        return jsonify({"error": "An unexpected server error occurred."}), 500


if __name__ == "__main__":
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    app.run(host="127.0.0.1", port=5000, debug=debug_mode)
