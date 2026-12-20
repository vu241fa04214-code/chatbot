// Grab references to key DOM elements
const chatContainer = document.getElementById("chat-container");
const chatForm = document.getElementById("chat-form");
const messageInput = document.getElementById("message-input");
const sendBtn = document.getElementById("send-btn");
const chatMessages = document.getElementById("chat-messages");
const welcomeScreen = document.getElementById("welcome-screen");
const newChatBtn = document.getElementById("new-chat-btn");

// Session state (cleared on page refresh or New Chat)
const MAX_MESSAGE_LENGTH = 8000;
const MAX_HISTORY_ITEMS = 40;
let conversationHistory = [];
let isSending = false;
let sessionId = 0; // Incremented on reset so late responses from old chats are ignored

// ==========================================================================
// Helpers: Safety, Copying, Scrolling & Input Sizing
// ==========================================================================

/**
 * Escape raw HTML characters so untrusted text cannot execute scripts.
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Copy text to the clipboard with a fallback for older browsers.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      // Fall through to legacy fallback
    }
  }

  try {
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(temp);
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * Briefly change a button label to confirm copying succeeded.
 * @param {HTMLButtonElement} button
 * @param {HTMLElement} labelEl
 * @param {string} originalLabel
 */
function flashCopiedState(button, labelEl, originalLabel) {
  labelEl.textContent = "Copied";
  button.disabled = true;
  setTimeout(() => {
    labelEl.textContent = originalLabel;
    button.disabled = false;
  }, 1500);
}

/**
 * Scroll the conversation area to show the newest message.
 */
function scrollToBottom() {
  chatContainer.scrollTop = chatContainer.scrollHeight;
}

/**
 * Resize the textarea smoothly based on its content (capped by CSS max-height).
 */
function autoResizeInput() {
  messageInput.style.height = "auto";
  messageInput.style.height = `${messageInput.scrollHeight}px`;
}

/**
 * Enable or disable message submission while a request is in flight.
 * @param {boolean} sending
 */
function setSendingState(sending) {
  isSending = sending;
  sendBtn.disabled = sending;
}

// ==========================================================================
// Safe Markdown Renderer (Zero External Dependencies)
// Escapes all HTML first, then converts common Markdown syntax.
// ==========================================================================

/**
 * Convert inline Markdown (code, safe links, bold, italic, strikethrough).
 * Expects input text to already be HTML-escaped.
 * @param {string} escapedText
 * @returns {string}
 */
function formatInlineMarkdown(escapedText) {
  const inlineCodes = [];

  // Pull inline `code` aside first so emphasis markers inside aren't parsed
  let text = escapedText.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `\u0000INLINECODE${inlineCodes.length}\u0000`;
    inlineCodes.push(`<code>${code}</code>`);
    return token;
  });

  // Safe links: allow only http:// and https:// URLs
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );

  // Bold + italic, bold, italic, strikethrough
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^\*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");

  // Restore inline code spans
  text = text.replace(/\u0000INLINECODE(\d+)\u0000/g, (_, idx) => inlineCodes[Number(idx)]);
  return text;
}

/**
 * Split a Markdown table row like "| a | b |" into cell strings.
 * @param {string} line
 * @returns {string[]}
 */
function parseTableCells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * Render Markdown text into safe HTML.
 * @param {string} rawMarkdown
 * @returns {string}
 */
function renderMarkdown(rawMarkdown) {
  const normalized = String(rawMarkdown || "").replace(/\r\n/g, "\n");
  const codeBlocks = [];

  // 1. Extract fenced code blocks before escaping/parsing the rest
  const withPlaceholders = normalized.replace(
    /```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g,
    (_, lang, code) => {
      const safeLang = escapeHtml(lang.trim() || "text");
      const safeCode = escapeHtml(code.replace(/\n$/, ""));
      const blockHtml =
        `<div class="code-block">` +
        `<div class="code-block-header">` +
        `<span>${safeLang}</span>` +
        `<button type="button" class="code-copy-btn">Copy</button>` +
        `</div>` +
        `<pre><code>${safeCode}</code></pre>` +
        `</div>`;
      const token = `\u0000CODEBLOCK${codeBlocks.length}\u0000`;
      codeBlocks.push(blockHtml);
      return `\n${token}\n`;
    }
  );

  // 2. Escape ALL remaining HTML so raw tags can never execute
  const lines = escapeHtml(withPlaceholders).split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Code block placeholder
    const codeMatch = trimmed.match(/^\u0000CODEBLOCK(\d+)\u0000$/);
    if (codeMatch) {
      html.push(codeBlocks[Number(codeMatch[1])]);
      i += 1;
      continue;
    }

    // Headings (# to ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      html.push(`<h${level}>${formatInlineMarkdown(headingMatch[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push("<hr>");
      i += 1;
      continue;
    }

    // Table (header row followed by separator row like | --- | --- |)
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(lines[i + 1].trim())
    ) {
      const headers = parseTableCells(trimmed);
      let tableHtml = "<table><thead><tr>";
      headers.forEach((cell) => {
        tableHtml += `<th>${formatInlineMarkdown(cell)}</th>`;
      });
      tableHtml += "</tr></thead><tbody>";
      i += 2;

      while (i < lines.length && lines[i].trim().includes("|")) {
        const rowCells = parseTableCells(lines[i]);
        tableHtml += "<tr>";
        rowCells.forEach((cell) => {
          tableHtml += `<td>${formatInlineMarkdown(cell)}</td>`;
        });
        tableHtml += "</tr>";
        i += 1;
      }

      tableHtml += "</tbody></table>";
      html.push(tableHtml);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith("&gt; ") || trimmed === "&gt;") {
      const quoteLines = [];
      while (i < lines.length) {
        const q = lines[i].trim();
        if (q.startsWith("&gt; ")) {
          quoteLines.push(formatInlineMarkdown(q.slice(5)));
          i += 1;
        } else if (q === "&gt;") {
          quoteLines.push("");
          i += 1;
        } else {
          break;
        }
      }
      html.push(`<blockquote><p>${quoteLines.join("<br>")}</p></blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^[-*+]\s+/, ""))}</li>`);
        i += 1;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive plain text lines)
    const paraLines = [];
    while (i < lines.length) {
      const curr = lines[i].trim();
      const nextIsTableSep =
        i + 1 < lines.length &&
        /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(lines[i + 1].trim());
      if (
        !curr ||
        /^\u0000CODEBLOCK\d+\u0000$/.test(curr) ||
        /^#{1,4}\s+/.test(curr) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curr) ||
        curr.startsWith("&gt; ") ||
        /^[-*+]\s+/.test(curr) ||
        /^\d+\.\s+/.test(curr) ||
        (curr.includes("|") && nextIsTableSep)
      ) {
        break;
      }
      paraLines.push(formatInlineMarkdown(curr));
      i += 1;
    }
    html.push(`<p>${paraLines.join("<br>")}</p>`);
  }

  return html.join("\n");
}

// ==========================================================================
// UI Rendering
// ==========================================================================

/**
 * Create the Copy button bar shown beneath assistant responses.
 * @param {string} rawText
 * @returns {HTMLDivElement}
 */
function createCopyActions(rawText) {
  const actions = document.createElement("div");
  actions.classList.add("message-actions");

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.classList.add("action-btn");
  copyBtn.setAttribute("aria-label", "Copy response");
  copyBtn.innerHTML =
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>` +
    `<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>` +
    `</svg>`;

  const label = document.createElement("span");
  label.textContent = "Copy";
  copyBtn.appendChild(label);

  copyBtn.addEventListener("click", async () => {
    const copied = await copyToClipboard(rawText);
    if (copied) {
      flashCopiedState(copyBtn, label, "Copy");
    }
  });

  actions.appendChild(copyBtn);
  return actions;
}

/**
 * Append a user, assistant, or error message to the conversation area.
 * @param {"user" | "assistant" | "error"} role
 * @param {string} text
 */
function appendMessage(role, text) {
  welcomeScreen.classList.add("hidden");

  const row = document.createElement("div");
  row.classList.add("message-row", `message-${role}`);

  if (role === "assistant") {
    const content = document.createElement("div");
    content.classList.add("message-content");
    content.innerHTML = renderMarkdown(text);
    row.appendChild(content);
    row.appendChild(createCopyActions(text));
  } else {
    const bubble = document.createElement("div");
    bubble.classList.add("message-bubble");
    bubble.textContent = text; // Plain text only for user and error messages
    row.appendChild(bubble);
  }

  chatMessages.appendChild(row);
  scrollToBottom();
}

/**
 * Append the subtle three-dot loading indicator and return its element.
 * @returns {HTMLDivElement}
 */
function appendLoadingIndicator() {
  welcomeScreen.classList.add("hidden");

  const row = document.createElement("div");
  row.classList.add("message-row", "message-assistant");
  row.setAttribute("aria-label", "Gemini is typing");

  const dots = document.createElement("div");
  dots.classList.add("typing-indicator");
  for (let i = 0; i < 3; i += 1) {
    const dot = document.createElement("span");
    dot.classList.add("typing-dot");
    dots.appendChild(dot);
  }

  row.appendChild(dots);
  chatMessages.appendChild(row);
  scrollToBottom();
  return row;
}

/**
 * Clear the current session history and restore the welcome screen.
 */
function resetChat() {
  sessionId += 1;
  conversationHistory = [];
  setSendingState(false);
  chatMessages.innerHTML = "";
  welcomeScreen.classList.remove("hidden");
  messageInput.value = "";
  autoResizeInput();
  messageInput.focus();
}

// ==========================================================================
// Chat Submission & API Call
// ==========================================================================

/**
 * Send the user's message and conversation history to Flask, then display the reply.
 * @param {string} userText
 */
async function sendMessage(userText) {
  if (isSending) {
    return;
  }

  const activeSession = sessionId;
  setSendingState(true);
  appendMessage("user", userText);
  messageInput.value = "";
  autoResizeInput();

  const loadingRow = appendLoadingIndicator();

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: userText,
        history: conversationHistory,
      }),
    });

    let data = {};
    try {
      data = await response.json();
    } catch (_) {
      data = {};
    }

    // Ignore response if the user clicked New Chat while waiting
    if (activeSession !== sessionId) {
      return;
    }

    loadingRow.remove();

    if (!response.ok) {
      appendMessage("error", data.error || "Something went wrong. Please try again.");
      return;
    }

    if (typeof data.reply !== "string" || !data.reply.trim()) {
      appendMessage("error", "Received an invalid response from the server.");
      return;
    }

    conversationHistory.push({ role: "user", text: userText });
    conversationHistory.push({ role: "model", text: data.reply });
    if (conversationHistory.length > MAX_HISTORY_ITEMS) {
      conversationHistory = conversationHistory.slice(-MAX_HISTORY_ITEMS);
    }

    appendMessage("assistant", data.reply);
  } catch (_) {
    if (activeSession !== sessionId) {
      return;
    }
    loadingRow.remove();
    appendMessage("error", "Could not reach the server. Is Flask running?");
  } finally {
    if (activeSession === sessionId) {
      setSendingState(false);
      messageInput.focus();
    }
  }
}

// ==========================================================================
// Event Listeners
// ==========================================================================

// Form submit (Send button or Enter key)
chatForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const text = messageInput.value.trim();
  if (!text || isSending) {
    return;
  }

  if (text.length > MAX_MESSAGE_LENGTH) {
    appendMessage(
      "error",
      `Message is too long. Please keep it under ${MAX_MESSAGE_LENGTH} characters.`
    );
    return;
  }

  sendMessage(text);
});

// Enter to send, Shift + Enter for newline (ignores IME composition Enter)
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

// Auto-grow textarea as the user types
messageInput.addEventListener("input", autoResizeInput);

// New Chat button
newChatBtn.addEventListener("click", resetChat);

// Delegated click handler for Copy buttons inside rendered code blocks
chatMessages.addEventListener("click", async (event) => {
  const button = event.target.closest(".code-copy-btn");
  if (!button) {
    return;
  }

  const codeEl = button.closest(".code-block")?.querySelector("pre code");
  if (!codeEl) {
    return;
  }

  const copied = await copyToClipboard(codeEl.textContent || "");
  if (copied) {
    flashCopiedState(button, button, "Copy");
  }
});
