// Select key HTML elements from the DOM
const chatArea = document.getElementById("chat-area");
const chatForm = document.getElementById("chat-form");
const messageInput = document.getElementById("message-input");
const sendBtn = document.getElementById("send-btn");
const stopBtn = document.getElementById("stop-btn");
const messagesContainer = document.getElementById("messages");
const welcomeScreen = document.getElementById("welcome-screen");
const newChatBtn = document.getElementById("new-chat-btn");
const themeToggleBtn = document.getElementById("theme-toggle");
const starterButtons = document.querySelectorAll(".starter-btn");

const MAX_MESSAGE_LENGTH = 4000;

// Track request state to prevent duplicate sends, allow stopping, and ignore stale replies
let isSending = false;
let chatGeneration = 0;
let activeController = null;

/**
 * Apply light or dark theme and persist the user's preference in localStorage.
 */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const nextTheme = theme === "dark" ? "light" : "dark";
  themeToggleBtn.setAttribute("aria-label", `Switch to ${nextTheme} theme`);
  themeToggleBtn.setAttribute("title", `Switch to ${nextTheme} theme`);
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const next = current === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    localStorage.setItem("theme", next);
  } catch (error) {
    // Ignore storage errors in restricted browsing modes
  }
}

/**
 * Escape raw HTML characters so untrusted text cannot execute as HTML or scripts.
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
 * Format inline Markdown (code, safe links, bold, italic) on already-escaped text.
 */
function formatInline(escapedText) {
  const inlineCodeSlots = [];

  let text = escapedText.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `\uE000IC${inlineCodeSlots.length}\uE001`;
    inlineCodeSlots.push(`<code>${code}</code>`);
    return token;
  });

  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

  text = text.replace(/\uE000IC(\d+)\uE001/g, (_, index) => inlineCodeSlots[Number(index)]);
  return text;
}

/**
 * Convert Markdown into safe HTML (escapes all raw HTML before formatting).
 * Code blocks are wrapped with a language header and a Copy button.
 */
function renderMarkdown(rawText) {
  const codeBlockSlots = [];

  const withoutBlocks = rawText.replace(/```([a-zA-Z0-9_-]*)\r?\n?([\s\S]*?)```/g, (_, lang, code) => {
    const token = `\n\uE000CB${codeBlockSlots.length}\uE001\n`;
    const cleanCode = escapeHtml(code.replace(/\r?\n$/, ""));
    const safeLang = lang ? escapeHtml(lang) : "code";
    const classAttr = lang ? ` class="language-${safeLang}"` : "";
    codeBlockSlots.push(
      `<div class="code-block">` +
        `<div class="code-block-header">` +
          `<span>${safeLang}</span>` +
          `<button type="button" class="code-copy-btn">Copy</button>` +
        `</div>` +
        `<pre><code${classAttr}>${cleanCode}</code></pre>` +
      `</div>`
    );
    return token;
  });

  const lines = withoutBlocks.split(/\r?\n/);
  const htmlParts = [];
  let inUl = false;
  let inOl = false;
  let paragraphLines = [];

  function flushParagraph() {
    if (paragraphLines.length > 0) {
      htmlParts.push(`<p>${paragraphLines.join("<br>")}</p>`);
      paragraphLines = [];
    }
  }

  function closeLists() {
    if (inUl) {
      htmlParts.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      htmlParts.push("</ol>");
      inOl = false;
    }
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    const blockMatch = trimmed.match(/^\uE000CB(\d+)\uE001$/);
    if (blockMatch) {
      flushParagraph();
      closeLists();
      htmlParts.push(codeBlockSlots[Number(blockMatch[1])]);
      continue;
    }

    if (!trimmed) {
      flushParagraph();
      closeLists();
      continue;
    }

    const escapedLine = escapeHtml(rawLine);

    const headingMatch = escapedLine.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch) {
      flushParagraph();
      closeLists();
      const level = headingMatch[1].length;
      htmlParts.push(`<h${level}>${formatInline(headingMatch[2])}</h${level}>`);
      continue;
    }

    if (escapedLine.startsWith("&gt; ")) {
      flushParagraph();
      closeLists();
      htmlParts.push(`<blockquote>${formatInline(escapedLine.slice(5))}</blockquote>`);
      continue;
    }

    const ulMatch = escapedLine.match(/^[-*]\s+(.*)$/);
    if (ulMatch) {
      flushParagraph();
      if (inOl) {
        htmlParts.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push("<ul>");
        inUl = true;
      }
      htmlParts.push(`<li>${formatInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = escapedLine.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      flushParagraph();
      if (inUl) {
        htmlParts.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push("<ol>");
        inOl = true;
      }
      htmlParts.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeLists();
    paragraphLines.push(formatInline(escapedLine));
  }

  flushParagraph();
  closeLists();

  return htmlParts.join("");
}

/**
 * Scroll the conversation area to the latest message only when near the bottom
 * (or forced when a user submits a new message).
 */
function scrollToBottom(force = false) {
  const distanceFromBottom =
    chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight;
  if (force || distanceFromBottom < 140) {
    chatArea.scrollTop = chatArea.scrollHeight;
  }
}

/**
 * Resize the textarea automatically as the user types multi-line prompts.
 */
function autoResizeInput() {
  messageInput.style.height = "auto";
  messageInput.style.height = `${messageInput.scrollHeight}px`;
}

/**
 * Toggle between Send and Stop buttons while waiting for Gemini's response.
 */
function setSending(sending) {
  isSending = sending;
  sendBtn.disabled = sending;
  sendBtn.hidden = sending;
  stopBtn.hidden = !sending;
  if (!sending) {
    activeController = null;
  }
}

/**
 * Abort the currently streaming response immediately.
 */
function stopGeneration() {
  if (activeController) {
    activeController.abort();
  }
}

/**
 * Copy text to the clipboard and give brief button feedback.
 */
async function copyToClipboard(text, button, labelEl) {
  const target = labelEl || button;
  try {
    await navigator.clipboard.writeText(text);
    target.textContent = "Copied";
  } catch (error) {
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "absolute";
    temp.style.left = "-9999px";
    document.body.appendChild(temp);
    temp.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(temp);
    target.textContent = ok ? "Copied" : "Failed";
  }

  setTimeout(() => {
    target.textContent = "Copy";
  }, 1500);
}

/**
 * Attach Copy button handlers to any rendered code blocks inside an element.
 */
function attachCodeCopyHandlers(container) {
  const buttons = container.querySelectorAll(".code-copy-btn");
  for (const btn of buttons) {
    btn.addEventListener("click", () => {
      const codeEl = btn.closest(".code-block")?.querySelector("pre code");
      if (codeEl) {
        copyToClipboard(codeEl.textContent, btn);
      }
    });
  }
}

/**
 * Create a Copy response action row beneath a finished (or stopped) assistant reply.
 */
function createCopyAction(rawText, wasStopped = false) {
  const actionsEl = document.createElement("div");
  actionsEl.classList.add("message-actions");

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.classList.add("copy-btn");
  copyBtn.setAttribute("aria-label", "Copy response");
  copyBtn.innerHTML =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="9" y="9" width="13" height="13" rx="2"/>' +
    '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>' +
    "</svg>" +
    "<span>Copy</span>";

  const labelEl = copyBtn.querySelector("span");
  copyBtn.addEventListener("click", () => copyToClipboard(rawText, copyBtn, labelEl));

  actionsEl.appendChild(copyBtn);

  if (wasStopped) {
    const note = document.createElement("span");
    note.classList.add("stopped-note");
    note.textContent = "Stopped";
    actionsEl.appendChild(note);
  }

  return actionsEl;
}

/**
 * Create and append a user, assistant, or error message block.
 */
function appendMessage(role, text) {
  const messageEl = document.createElement("article");
  messageEl.classList.add("message", role);

  const roleLabel = document.createElement("div");
  roleLabel.classList.add("message-role");
  roleLabel.textContent = role === "user" ? "You" : role === "assistant" ? "Gemini" : "Error";

  const contentEl = document.createElement("div");
  contentEl.classList.add("message-content");

  if (role === "assistant") {
    contentEl.innerHTML = renderMarkdown(text);
    attachCodeCopyHandlers(contentEl);
  } else {
    contentEl.textContent = text;
  }

  messageEl.appendChild(roleLabel);
  messageEl.appendChild(contentEl);

  if (role === "assistant") {
    messageEl.appendChild(createCopyAction(text));
  }

  messagesContainer.appendChild(messageEl);
  scrollToBottom(true);
  return messageEl;
}

/**
 * Create a live assistant bubble that shows pulsing dots first, then streams text.
 */
function createStreamingMessage() {
  const messageEl = document.createElement("article");
  messageEl.classList.add("message", "assistant");

  const roleLabel = document.createElement("div");
  roleLabel.classList.add("message-role");
  roleLabel.textContent = "Gemini";

  const indicator = document.createElement("div");
  indicator.classList.add("typing-indicator");
  indicator.setAttribute("aria-label", "Gemini is typing");
  indicator.innerHTML = "<span></span><span></span><span></span>";

  const contentEl = document.createElement("div");
  contentEl.classList.add("message-content");
  contentEl.hidden = true;

  messageEl.appendChild(roleLabel);
  messageEl.appendChild(indicator);
  messageEl.appendChild(contentEl);
  messagesContainer.appendChild(messageEl);
  scrollToBottom(true);

  return { messageEl, indicator, contentEl };
}

/**
 * Stream Gemini's reply line-by-line from POST /chat/stream so words appear fast.
 */
async function sendMessage(event) {
  event.preventDefault();

  if (isSending) {
    return;
  }

  const userText = messageInput.value.trim();
  if (!userText) {
    return;
  }

  if (userText.length > MAX_MESSAGE_LENGTH) {
    welcomeScreen.classList.add("hidden");
    appendMessage("error", `Message is too long (maximum ${MAX_MESSAGE_LENGTH} characters).`);
    return;
  }

  const currentGeneration = chatGeneration;
  const controller = new AbortController();
  activeController = controller;

  welcomeScreen.classList.add("hidden");
  appendMessage("user", userText);

  messageInput.value = "";
  autoResizeInput();
  setSending(true);

  const { messageEl, indicator, contentEl } = createStreamingMessage();
  let accumulated = "";
  let streamError = null;
  let reader = null;

  try {
    const response = await fetch("/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: userText }),
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "";

    // Validation errors return standard JSON before streaming begins
    if (!response.ok) {
      const data = contentType.includes("application/json") ? await response.json() : {};
      if (currentGeneration !== chatGeneration) {
        return;
      }
      messageEl.remove();
      appendMessage("error", data.error || "Something went wrong on the server.");
      return;
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (currentGeneration !== chatGeneration) {
        reader.cancel();
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }
        const payload = JSON.parse(line);

        if (payload.error) {
          streamError = payload.error;
          break;
        }

        if (payload.delta) {
          if (contentEl.hidden) {
            indicator.remove();
            contentEl.hidden = false;
            contentEl.classList.add("streaming-cursor");
          }
          accumulated += payload.delta;
          contentEl.style.whiteSpace = "pre-wrap";
          contentEl.textContent = accumulated;
          scrollToBottom(false);
        }
      }

      if (streamError) {
        break;
      }
    }

    if (currentGeneration !== chatGeneration) {
      return;
    }

    if (streamError) {
      messageEl.remove();
      appendMessage("error", streamError);
      return;
    }

    if (!accumulated.trim()) {
      messageEl.remove();
      appendMessage("error", "Gemini returned an empty response. Try again.");
      return;
    }

    // Finalize bubble with safe Markdown, code block copy buttons, and response Copy button
    indicator.remove();
    contentEl.hidden = false;
    contentEl.style.whiteSpace = "";
    contentEl.classList.remove("streaming-cursor");
    contentEl.innerHTML = renderMarkdown(accumulated);
    attachCodeCopyHandlers(contentEl);
    messageEl.appendChild(createCopyAction(accumulated));
    scrollToBottom(false);
  } catch (error) {
    if (currentGeneration !== chatGeneration) {
      return;
    }

    if (error.name === "AbortError") {
      if (reader) {
        reader.cancel().catch(() => {});
      }
      indicator.remove();
      contentEl.classList.remove("streaming-cursor");
      contentEl.style.whiteSpace = "";
      contentEl.hidden = false;

      if (accumulated.trim()) {
        contentEl.innerHTML = renderMarkdown(accumulated);
        attachCodeCopyHandlers(contentEl);
        messageEl.appendChild(createCopyAction(accumulated, true));
      } else {
        contentEl.innerHTML = '<span class="stopped-note">Response stopped.</span>';
      }
      scrollToBottom(false);
      return;
    }

    messageEl.remove();
    appendMessage("error", "Could not reach the server. Is Flask running?");
  } finally {
    if (currentGeneration === chatGeneration) {
      setSending(false);
      messageInput.focus();
    }
  }
}

/**
 * Reset server-side conversation history and return the UI to the welcome state.
 */
async function resetChat() {
  chatGeneration += 1;
  if (activeController) {
    activeController.abort();
  }
  setSending(false);

  messagesContainer.innerHTML = "";
  welcomeScreen.classList.remove("hidden");
  messageInput.value = "";
  autoResizeInput();
  messageInput.focus();

  try {
    await fetch("/reset", { method: "POST" });
  } catch (error) {
    // UI is already cleared even if the server is temporarily unreachable
  }
}

// Sync toggle button aria-label with the theme applied in <head>
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");

// Click a starter prompt chip to immediately send it
for (const btn of starterButtons) {
  btn.addEventListener("click", () => {
    const prompt = btn.dataset.prompt || "";
    if (!prompt || isSending) {
      return;
    }
    messageInput.value = prompt;
    chatForm.requestSubmit();
  });
}

// Keyboard shortcut: Enter sends, Shift + Enter adds a new line
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

messageInput.addEventListener("input", autoResizeInput);
chatForm.addEventListener("submit", sendMessage);
stopBtn.addEventListener("click", stopGeneration);
newChatBtn.addEventListener("click", resetChat);
themeToggleBtn.addEventListener("click", toggleTheme);
