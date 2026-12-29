/**
 * LuminaLearn — Frontend Chat Logic
 * Handles chat history persistence, safe Markdown rendering, study modes,
 * typing indicators, copy feedback, clear confirmation, and async POST /chat calls.
 */

(() => {
  "use strict";

  const STORAGE_KEY = "luminalearn_chat_history_v1";
  const MODE_STORAGE_KEY = "luminalearn_study_mode_v1";
  const MAX_STORED_MESSAGES = 60;

  const MODE_LABELS = {
    beginner: "Beginner Friendly",
    step_by_step: "Step-by-Step",
    quiz: "Quiz Me",
  };

  const WELCOME_MESSAGE = {
    id: "welcome",
    role: "assistant",
    isWelcome: true,
    content:
      "Hello! I'm **LuminaLearn**, your Education & Learning AI tutor. 👋\n\n" +
      "I can help you:\n" +
      "- Break down tricky concepts in **Math, Science, Coding, History, or Literature**\n" +
      "- Walk through homework problems **step by step**\n" +
      "- Build **study plans**, flashcards, and quick **practice quizzes**\n\n" +
      "Choose a study mode on the left, click a starter topic, or type any learning question below to begin!",
    timestamp: new Date().toISOString(),
  };

  // DOM Elements
  const navbar = document.getElementById("navbar");
  const mobileMenuBtn = document.getElementById("mobileMenuBtn");
  const mobileNav = document.getElementById("mobileNav");
  const dismissBannerBtn = document.getElementById("dismissBannerBtn");
  const setupBanner = document.getElementById("setupBanner");

  const studyModeGroup = document.getElementById("studyModeGroup");
  const activeModeLabel = document.getElementById("activeModeLabel");
  const messageCountBadge = document.getElementById("messageCountBadge");

  const chatMessages = document.getElementById("chatMessages");
  const typingIndicator = document.getElementById("typingIndicator");
  const errorBanner = document.getElementById("errorBanner");
  const errorText = document.getElementById("errorText");
  const retryBtn = document.getElementById("retryBtn");
  const dismissErrorBtn = document.getElementById("dismissErrorBtn");

  const chatForm = document.getElementById("chatForm");
  const chatInput = document.getElementById("chatInput");
  const sendBtn = document.getElementById("sendBtn");
  const charCount = document.getElementById("charCount");

  const clearChatBtn = document.getElementById("clearChatBtn");
  const clearConfirm = document.getElementById("clearConfirm");
  const confirmClearBtn = document.getElementById("confirmClearBtn");
  const cancelClearBtn = document.getElementById("cancelClearBtn");

  const toast = document.getElementById("toast");

  // Application State
  let messages = [];
  let studyMode = "beginner";
  let isLoading = false;
  let lastFailedText = "";
  let toastTimer = null;

  // ============================================================
  // Helpers: Time, Storage, Toast, Escaping
  // ============================================================

  function generateId() {
    return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function formatTimestamp(isoString) {
    try {
      const date = isoString ? new Date(isoString) : new Date();
      return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2400);
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [{ ...WELCOME_MESSAGE, timestamp: new Date().toISOString() }];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return [{ ...WELCOME_MESSAGE, timestamp: new Date().toISOString() }];
      }
      return parsed;
    } catch {
      return [{ ...WELCOME_MESSAGE, timestamp: new Date().toISOString() }];
    }
  }

  function saveHistory() {
    try {
      const trimmed = messages.slice(-MAX_STORED_MESSAGES);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota / privacy mode errors cleanly.
    }
  }

  function loadStudyMode() {
    try {
      const saved = localStorage.getItem(MODE_STORAGE_KEY);
      return MODE_LABELS[saved] ? saved : "beginner";
    } catch {
      return "beginner";
    }
  }

  function saveStudyMode(mode) {
    try {
      localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage errors cleanly.
    }
  }

  // ============================================================
  // Safe Lightweight Markdown Renderer (XSS-Safe)
  // ============================================================

  function renderInlineMarkdown(escapedText) {
    return escapedText
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  }

  function renderMarkdownBlock(blockText) {
    const lines = blockText.split("\n");
    const htmlParts = [];
    let listType = null;

    const closeList = () => {
      if (listType) {
        htmlParts.push(`</${listType}>`);
        listType = null;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();

      if (!line) {
        closeList();
        continue;
      }

      // Headings (# / ## / ###)
      const headingMatch = line.match(/^#{1,3}\s+(.*)$/);
      if (headingMatch) {
        closeList();
        htmlParts.push(`<h4>${renderInlineMarkdown(escapeHtml(headingMatch[1]))}</h4>`);
        continue;
      }

      // Unordered list (- or *)
      const bulletMatch = line.match(/^[-*]\s+(.*)$/);
      if (bulletMatch) {
        if (listType !== "ul") {
          closeList();
          htmlParts.push("<ul>");
          listType = "ul";
        }
        htmlParts.push(`<li>${renderInlineMarkdown(escapeHtml(bulletMatch[1]))}</li>`);
        continue;
      }

      // Ordered list (1. 2. ...)
      const orderedMatch = line.match(/^\d+\.\s+(.*)$/);
      if (orderedMatch) {
        if (listType !== "ol") {
          closeList();
          htmlParts.push("<ol>");
          listType = "ol";
        }
        htmlParts.push(`<li>${renderInlineMarkdown(escapeHtml(orderedMatch[1]))}</li>`);
        continue;
      }

      closeList();
      htmlParts.push(`<p>${renderInlineMarkdown(escapeHtml(line))}</p>`);
    }

    closeList();
    return htmlParts.join("");
  }

  function formatMessageContent(rawText) {
    const text = String(rawText || "");
    const codeBlockRegex = /```[\w-]*\n?([\s\S]*?)```/g;
    let lastIndex = 0;
    let output = "";
    let match;

    while ((match = codeBlockRegex.exec(text)) !== null) {
      const before = text.slice(lastIndex, match.index);
      if (before) {
        output += renderMarkdownBlock(before);
      }
      output += `<pre><code>${escapeHtml(match[1].replace(/\n$/, ""))}</code></pre>`;
      lastIndex = codeBlockRegex.lastIndex;
    }

    const remaining = text.slice(lastIndex);
    if (remaining) {
      output += renderMarkdownBlock(remaining);
    }

    return output || `<p>${escapeHtml(text)}</p>`;
  }

  // ============================================================
  // Avatar SVGs
  // ============================================================

  const AI_AVATAR_SVG = `
    <svg viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <rect width="36" height="36" rx="12" fill="#1F6E6C"/>
      <path d="M18 8L8 13l10 5 10-5-10-5z" fill="#FAF8F4"/>
      <path d="M12 16v5.5c0 2 2.7 3.5 6 3.5s6-1.5 6-3.5V16l-6 3-6-3z" fill="#CBE3E1"/>
      <path d="M26 14.5v7" stroke="#F2B84B" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="26" cy="23.5" r="2" fill="#F2B84B"/>
    </svg>`;

  const USER_AVATAR_SVG = `
    <svg viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="18" cy="14" r="5.5" fill="#FAF8F4"/>
      <path d="M8.5 29c1.2-5 5-7.8 9.5-7.8s8.3 2.8 9.5 7.8" fill="#FAF8F4"/>
    </svg>`;

  const COPY_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" stroke-width="2"/>
      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" stroke="currentColor" stroke-width="2"/>
    </svg>`;

  const CHECK_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;

  // ============================================================
  // Clipboard Utility
  // ============================================================

  async function copyToClipboard(text, button) {
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    // Fallback for non-HTTPS local previews
    if (!copied) {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      document.body.removeChild(textarea);
    }

    if (copied) {
      button.classList.add("is-copied");
      button.innerHTML = `${CHECK_ICON_SVG}<span>Copied!</span>`;
      setTimeout(() => {
        button.classList.remove("is-copied");
        button.innerHTML = `${COPY_ICON_SVG}<span>Copy</span>`;
      }, 2000);
    } else {
      showToast("Could not copy automatically. Please select and copy the text.");
    }
  }

  // ============================================================
  // DOM Rendering
  // ============================================================

  function scrollToBottom(smooth = true) {
    chatMessages.scrollTo({
      top: chatMessages.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  }

  function updateMessageCount() {
    const count = messages.length;
    messageCountBadge.textContent = count === 1 ? "1 message" : `${count} messages`;
  }

  function createMessageElement(msg) {
    const isUser = msg.role === "user";
    const row = document.createElement("div");
    row.className = `message-row ${isUser ? "is-user" : "is-ai"}`;
    row.dataset.id = msg.id;

    const avatar = document.createElement("div");
    avatar.className = `avatar ${isUser ? "avatar-user" : "avatar-ai"}`;
    avatar.innerHTML = isUser ? USER_AVATAR_SVG : AI_AVATAR_SVG;

    const contentWrap = document.createElement("div");
    contentWrap.className = "message-content-wrap";

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";

    if (msg.isWelcome && !isUser) {
      const badge = document.createElement("div");
      badge.className = "welcome-tag";
      badge.textContent = "Welcome to LuminaLearn";
      bubble.appendChild(badge);
    }

    const body = document.createElement("div");
    if (isUser) {
      body.innerHTML = `<p>${escapeHtml(msg.content).replace(/\n/g, "<br>")}</p>`;
    } else {
      body.innerHTML = formatMessageContent(msg.content);
    }
    bubble.appendChild(body);

    const meta = document.createElement("div");
    meta.className = "message-meta";

    const time = document.createElement("time");
    time.dateTime = msg.timestamp || "";
    time.textContent = formatTimestamp(msg.timestamp);
    meta.appendChild(time);

    if (!isUser && !msg.isWelcome) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "copy-btn";
      copyBtn.setAttribute("aria-label", "Copy AI response");
      copyBtn.innerHTML = `${COPY_ICON_SVG}<span>Copy</span>`;
      copyBtn.addEventListener("click", () => copyToClipboard(msg.content, copyBtn));
      meta.appendChild(copyBtn);
    }

    contentWrap.appendChild(bubble);
    contentWrap.appendChild(meta);

    row.appendChild(avatar);
    row.appendChild(contentWrap);

    return row;
  }

  function renderAllMessages() {
    chatMessages.innerHTML = "";
    const fragment = document.createDocumentFragment();
    for (const msg of messages) {
      fragment.appendChild(createMessageElement(msg));
    }
    chatMessages.appendChild(fragment);
    updateMessageCount();
    scrollToBottom(false);
  }

  function appendMessage(msg) {
    messages.push(msg);
    saveHistory();
    chatMessages.appendChild(createMessageElement(msg));
    updateMessageCount();
    scrollToBottom(true);
  }

  function setLoadingState(active) {
    isLoading = active;
    typingIndicator.hidden = !active;
    sendBtn.disabled = active;
    sendBtn.classList.toggle("is-loading", active);
    chatInput.disabled = active;
    if (active) {
      scrollToBottom(true);
    } else {
      chatInput.focus();
    }
  }

  function showError(message, failedText = "") {
    lastFailedText = failedText;
    errorText.textContent = message;
    retryBtn.hidden = !failedText;
    errorBanner.hidden = false;
  }

  function hideError() {
    errorBanner.hidden = true;
    lastFailedText = "";
  }

  function autoResizeInput() {
    chatInput.style.height = "auto";
    chatInput.style.height = `${Math.min(chatInput.scrollHeight, 140)}px`;
  }

  function updateCharCount() {
    const len = chatInput.value.length;
    charCount.textContent = `${len} / 2000`;
    charCount.classList.toggle("is-near-limit", len > 1800);
  }

  function applyStudyModeUI(mode) {
    studyMode = MODE_LABELS[mode] ? mode : "beginner";
    activeModeLabel.textContent = MODE_LABELS[studyMode];

    const buttons = studyModeGroup.querySelectorAll(".mode-btn");
    buttons.forEach((btn) => {
      const isMatch = btn.dataset.mode === studyMode;
      btn.classList.toggle("is-active", isMatch);
      btn.setAttribute("aria-checked", String(isMatch));
    });
  }

  // ============================================================
  // Send Message to FastAPI Backend (POST /chat)
  // ============================================================

  async function sendMessage(rawText, options = { appendUser: true }) {
    const text = String(rawText || "").trim();
    if (!text || isLoading) return;

    hideError();

    // Build history context from previous turns (excluding welcome greeting).
    const historyPayload = messages
      .filter((m) => !m.isWelcome)
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));

    if (options.appendUser) {
      appendMessage({
        id: generateId(),
        role: "user",
        content: text,
        timestamp: new Date().toISOString(),
      });
      chatInput.value = "";
      autoResizeInput();
      updateCharCount();
    }

    setLoadingState(true);

    try {
      const response = await fetch("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: historyPayload,
          study_mode: studyMode,
        }),
      });

      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }

      if (!response.ok) {
        const msg =
          data.detail ||
          data.error ||
          `Server returned an unexpected error (${response.status}).`;
        showError(msg, text);
        return;
      }

      const reply = (data.reply || "").trim();
      if (!reply) {
        showError("Received an empty response from the tutor. Please try again.", text);
        return;
      }

      appendMessage({
        id: generateId(),
        role: "assistant",
        content: reply,
        timestamp: data.timestamp || new Date().toISOString(),
      });
    } catch {
      showError(
        "Unable to reach the server. Make sure the FastAPI app is running and try again.",
        text
      );
    } finally {
      setLoadingState(false);
    }
  }

  // ============================================================
  // Event Wiring
  // ============================================================

  // Sticky navbar elevation on scroll
  window.addEventListener(
    "scroll",
    () => {
      navbar.classList.toggle("is-scrolled", window.scrollY > 12);
    },
    { passive: true }
  );

  // Mobile navigation drawer
  if (mobileMenuBtn && mobileNav) {
    mobileMenuBtn.addEventListener("click", () => {
      const isExpanded = mobileMenuBtn.getAttribute("aria-expanded") === "true";
      mobileMenuBtn.setAttribute("aria-expanded", String(!isExpanded));
      mobileNav.hidden = isExpanded;
    });

    mobileNav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        mobileMenuBtn.setAttribute("aria-expanded", "false");
        mobileNav.hidden = true;
      });
    });
  }

  // Dismiss setup notice banner
  if (dismissBannerBtn && setupBanner) {
    dismissBannerBtn.addEventListener("click", () => {
      setupBanner.remove();
    });
  }

  // Study mode selector
  studyModeGroup.addEventListener("click", (event) => {
    const btn = event.target.closest(".mode-btn");
    if (!btn) return;
    const mode = btn.dataset.mode;
    if (!mode || mode === studyMode) return;
    applyStudyModeUI(mode);
    saveStudyMode(mode);
    showToast(`Study mode switched to ${MODE_LABELS[mode]}`);
  });

  // Suggested prompt chips & Subject cards
  function handleQuickPrompt(promptText) {
    if (!promptText || isLoading) return;
    const tutorSection = document.getElementById("tutor");
    if (tutorSection) {
      tutorSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    sendMessage(promptText, { appendUser: true });
  }

  document.querySelectorAll(".prompt-chip, .subject-card").forEach((el) => {
    el.addEventListener("click", () => handleQuickPrompt(el.dataset.prompt));
  });

  // Form submit
  chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage(chatInput.value, { appendUser: true });
  });

  // Enter to send, Shift+Enter for newline
  chatInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage(chatInput.value, { appendUser: true });
    }
  });

  chatInput.addEventListener("input", () => {
    autoResizeInput();
    updateCharCount();
  });

  // Clear chat inline confirmation
  clearChatBtn.addEventListener("click", () => {
    clearChatBtn.hidden = true;
    clearConfirm.hidden = false;
  });

  cancelClearBtn.addEventListener("click", () => {
    clearConfirm.hidden = true;
    clearChatBtn.hidden = false;
  });

  confirmClearBtn.addEventListener("click", () => {
    messages = [{ ...WELCOME_MESSAGE, timestamp: new Date().toISOString() }];
    saveHistory();
    renderAllMessages();
    hideError();
    clearConfirm.hidden = true;
    clearChatBtn.hidden = false;
    showToast("Chat history cleared");
  });

  // Error retry & dismiss
  retryBtn.addEventListener("click", () => {
    if (!lastFailedText) return;
    const retryText = lastFailedText;
    hideError();
    // Avoid duplicating the user message bubble when retrying.
    sendMessage(retryText, { appendUser: false });
  });

  dismissErrorBtn.addEventListener("click", hideError);

  // ============================================================
  // Initialize App
  // ============================================================

  studyMode = loadStudyMode();
  applyStudyModeUI(studyMode);
  messages = loadHistory();
  renderAllMessages();
  updateCharCount();
})();
