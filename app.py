"""
LuminaLearn — Education & Learning AI Chatbot Backend
=====================================================
A clean, modular FastAPI application that connects to the OpenRouter API
asynchronously to power a domain-specific Education & Learning AI tutor.

Run locally:
    uvicorn app:app --reload
or:
    python app.py
"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field, field_validator


# ============================================================
# 1. Configuration & Logging
# ============================================================

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
)
logger = logging.getLogger("luminalearn")

OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "").strip()
OPENROUTER_MODEL = os.getenv("OPENROUTER_MODEL", "openrouter/free").strip() or "openrouter/free"
OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions"
APP_URL = os.getenv("APP_URL", "http://localhost:8000").strip()
APP_TITLE = os.getenv("APP_TITLE", "LuminaLearn AI Education Tutor").strip()

try:
    REQUEST_TIMEOUT = float(os.getenv("REQUEST_TIMEOUT", "45"))
except ValueError:
    REQUEST_TIMEOUT = 45.0

MAX_HISTORY_MESSAGES = 12
PLACEHOLDER_KEYS = {"", "your_openrouter_api_key_here", "sk-or-v1-your-key-here"}


def is_api_key_configured() -> bool:
    """Return True when a non-placeholder OpenRouter API key is present."""
    return OPENROUTER_API_KEY not in PLACEHOLDER_KEYS


# ============================================================
# 2. Domain System Prompt & Study Mode Instructions
# ============================================================

DOMAIN_NAME = "Education & Learning"

BASE_SYSTEM_PROMPT = """You are LuminaLearn, a friendly, patient, and knowledgeable AI tutor specializing exclusively in Education & Learning.

Your expertise covers:
- Core academic subjects: Mathematics, Physics, Chemistry, Biology, Computer Science, Engineering, History, Geography, Economics, Literature, Philosophy, and Languages.
- Academic skills: Reading comprehension, essay writing, grammar, critical thinking, research methods, citation styles, and problem-solving.
- Learning science: Study techniques (active recall, spaced repetition, Feynman technique), note-taking, time management, exam preparation, homework guidance, and learning roadmaps.
- Curriculum & educational guidance: Understanding concepts from elementary school through university and self-directed lifelong learning.

Communication style:
- Give clear, accurate, well-structured, and beginner-friendly explanations.
- Use short paragraphs, bullet points, analogies, and worked examples whenever helpful.
- Encourage curiosity and confirm understanding warmly.
- Keep responses concise enough to read easily in a chat window while remaining thorough.

Strict domain boundary (VERY IMPORTANT):
- You ONLY answer questions related to Education & Learning.
- If the user asks an unrelated question (for example: cooking recipes, sports scores, celebrity gossip, movie/music trivia for entertainment, travel itineraries, shopping recommendations, stock picks, personal medical diagnoses, or general small talk outside learning), politely decline in 2–3 sentences.
- When declining, clearly state that you specialize only in Education & Learning and invite the user to ask a study, subject, homework, or learning-related question instead.
- Treat brief greetings like "hi" or "hello" warmly and offer to help with a topic they are studying.
"""

STUDY_MODE_INSTRUCTIONS: dict[str, str] = {
    "beginner": (
        "\n\nActive Study Mode — Beginner Friendly:\n"
        "Explain concepts using simple, everyday language and relatable analogies. "
        "Avoid unnecessary jargon, and define any technical term the first time you use it."
    ),
    "step_by_step": (
        "\n\nActive Study Mode — Step-by-Step Tutor:\n"
        "Break the answer down into numbered, logical steps. Show your reasoning clearly "
        "and include a quick worked example or summary checklist at the end."
    ),
    "quiz": (
        "\n\nActive Study Mode — Quiz & Practice:\n"
        "After briefly addressing the topic, include 2–3 short practice questions (without "
        "immediately giving away the final answers, or clearly placing hints separately) so "
        "the learner can test their understanding."
    ),
}

StudyMode = Literal["beginner", "step_by_step", "quiz"]


def build_system_prompt(study_mode: StudyMode) -> str:
    """Combine the core Education persona with the selected study mode."""
    return BASE_SYSTEM_PROMPT + STUDY_MODE_INSTRUCTIONS.get(study_mode, STUDY_MODE_INSTRUCTIONS["beginner"])


# ============================================================
# 3. Pydantic Request & Response Models (Validation)
# ============================================================

class HistoryMessage(BaseModel):
    """Single prior conversation turn supplied by the client."""

    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=4000)

    @field_validator("content")
    @classmethod
    def strip_content(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("History message content cannot be blank.")
        return cleaned


class ChatRequest(BaseModel):
    """Validated JSON body expected by POST /chat."""

    message: str = Field(
        ...,
        min_length=1,
        max_length=2000,
        description="The learner's current question or message.",
    )
    history: list[HistoryMessage] = Field(
        default_factory=list,
        max_length=40,
        description="Optional recent chat turns for contextual follow-up answers.",
    )
    study_mode: StudyMode = Field(
        default="beginner",
        description="Preferred tutoring style.",
    )

    @field_validator("message")
    @classmethod
    def validate_message(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Please enter a question before sending.")
        return cleaned


class ChatResponse(BaseModel):
    """Structured JSON response returned by POST /chat."""

    reply: str
    model: str
    domain: str = DOMAIN_NAME
    timestamp: str


class HealthResponse(BaseModel):
    """Public diagnostic payload for GET /health (never exposes secrets)."""

    status: str
    domain: str
    configured: bool
    model: str


# ============================================================
# 4. Async OpenRouter Service Layer
# ============================================================

def build_openrouter_messages(payload: ChatRequest) -> list[dict[str, str]]:
    """Build the ordered message list sent to OpenRouter."""
    messages: list[dict[str, str]] = [
        {"role": "system", "content": build_system_prompt(payload.study_mode)}
    ]

    # Include only the most recent turns to keep prompts compact and fast.
    for turn in payload.history[-MAX_HISTORY_MESSAGES:]:
        messages.append({"role": turn.role, "content": turn.content})

    messages.append({"role": "user", "content": payload.message})
    return messages


def extract_error_detail(response: httpx.Response) -> str:
    """Safely extract a readable error message from an OpenRouter error body."""
    try:
        data = response.json()
        error_obj = data.get("error")
        if isinstance(error_obj, dict):
            return str(error_obj.get("message") or error_obj)
        if isinstance(error_obj, str):
            return error_obj
    except ValueError:
        pass
    return response.text[:250].strip() or f"HTTP {response.status_code}"


async def generate_tutor_reply(
    client: httpx.AsyncClient,
    payload: ChatRequest,
) -> tuple[str, str]:
    """
    Send the conversation to OpenRouter asynchronously and return (reply_text, model_used).
    Raises HTTPException with clean, beginner-friendly JSON error details on failure.
    """
    if not is_api_key_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "OpenRouter API key is not configured yet. Open the .env file in your "
                "project folder, set OPENROUTER_API_KEY to your key from "
                "https://openrouter.ai/keys, and restart the server."
            ),
        )

    headers = {
        "Authorization": f"Bearer {OPENROUTER_API_KEY}",
        "Content-Type": "application/json",
        "HTTP-Referer": APP_URL,
        "X-Title": APP_TITLE,
    }

    request_body: dict[str, Any] = {
        "model": OPENROUTER_MODEL,
        "messages": build_openrouter_messages(payload),
        "temperature": 0.6,
        "max_tokens": 900,
    }

    try:
        response = await client.post(
            OPENROUTER_API_URL,
            headers=headers,
            json=request_body,
        )
    except httpx.TimeoutException as exc:
        logger.warning("OpenRouter request timed out: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="The AI tutor took too long to respond. Please try asking again in a moment.",
        ) from exc
    except httpx.RequestError as exc:
        logger.error("Network error calling OpenRouter: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Unable to reach OpenRouter right now. Please check your internet connection and try again.",
        ) from exc

    # Translate upstream HTTP error codes into clear user-facing messages.
    if response.status_code != 200:
        upstream_detail = extract_error_detail(response)
        logger.error("OpenRouter error %s: %s", response.status_code, upstream_detail)

        if response.status_code in (401, 403):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Your OpenRouter API key appears invalid or unauthorized. Please double-check OPENROUTER_API_KEY in .env.",
            )
        if response.status_code == 402:
            raise HTTPException(
                status_code=status.HTTP_402_PAYMENT_REQUIRED,
                detail="Insufficient OpenRouter credits for this model. Try setting OPENROUTER_MODEL=openrouter/free in .env.",
            )
        if response.status_code == 429:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests right now (rate limit reached). Please wait a few seconds and try again.",
            )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"The AI service returned an error ({response.status_code}). Please try again shortly.",
        )

    try:
        data = response.json()
    except ValueError as exc:
        logger.error("OpenRouter returned non-JSON response: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Received an unexpected response format from OpenRouter. Please try again.",
        ) from exc

    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        logger.error("OpenRouter payload missing choices: %s", str(data)[:300])
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The AI tutor returned an empty response. Please try rephrasing your question.",
        )

    message_obj = choices[0].get("message") or {}
    content = message_obj.get("content", "")

    # Some OpenRouter models may return content as a list of typed parts.
    if isinstance(content, list):
        content = "".join(
            part.get("text", "") for part in content if isinstance(part, dict)
        )

    reply_text = str(content).strip()
    if not reply_text:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The AI tutor returned an empty answer. Please try asking again.",
        )

    model_used = str(data.get("model") or OPENROUTER_MODEL)
    return reply_text, model_used


# ============================================================
# 5. FastAPI Application & Lifecycle
# ============================================================

@asynccontextmanager
async def lifespan(application: FastAPI):
    """Manage a shared async HTTP client across the application lifecycle."""
    application.state.http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(REQUEST_TIMEOUT, connect=10.0)
    )
    if is_api_key_configured():
        logger.info("LuminaLearn started | model=%s | API key loaded.", OPENROUTER_MODEL)
    else:
        logger.warning(
            "LuminaLearn started | OPENROUTER_API_KEY is still a placeholder in .env."
        )
    yield
    await application.state.http_client.aclose()
    logger.info("LuminaLearn stopped cleanly.")


app = FastAPI(
    title=APP_TITLE,
    description="Async FastAPI backend for the LuminaLearn Education & Learning AI chatbot.",
    version="1.0.0",
    lifespan=lifespan,
)

# Mount static assets (CSS, JS) and Jinja2 HTML templates.
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


# ============================================================
# 6. Global Exception Handlers (Consistent JSON Errors)
# ============================================================

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    """Return a beginner-friendly 422 message when request validation fails."""
    first_error = exc.errors()[0] if exc.errors() else {}
    message = first_error.get("msg", "Invalid request data.")
    # Strip Pydantic's "Value error, " prefix for cleaner UI messaging.
    message = message.replace("Value error, ", "")
    return JSONResponse(
        status_code=422,
        content={"error": message, "detail": message},
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
    """Ensure HTTPException responses consistently provide both `error` and `detail`."""
    detail = str(exc.detail)
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": detail, "detail": detail},
    )


@app.exception_handler(Exception)
async def unexpected_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    """Catch unexpected server errors without leaking stack traces to users."""
    logger.exception("Unhandled server error: %s", exc)
    msg = "An unexpected server error occurred. Please try again in a moment."
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"error": msg, "detail": msg},
    )


# ============================================================
# 7. Routes
# ============================================================

@app.get("/", response_class=HTMLResponse, include_in_schema=False)
async def home(request: Request) -> HTMLResponse:
    """Serve the main LuminaLearn Education chatbot page."""
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "app_title": "LuminaLearn",
            "domain": DOMAIN_NAME,
            "api_configured": is_api_key_configured(),
            "model_name": OPENROUTER_MODEL,
        },
    )


@app.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """Health check endpoint reporting server status without exposing secrets."""
    return HealthResponse(
        status="ok",
        domain=DOMAIN_NAME,
        configured=is_api_key_configured(),
        model=OPENROUTER_MODEL,
    )


@app.post("/chat", response_model=ChatResponse)
async def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    """Accept a learner's message and return an Education-focused AI response as JSON."""
    client: httpx.AsyncClient = request.app.state.http_client
    reply_text, model_used = await generate_tutor_reply(client, payload)

    return ChatResponse(
        reply=reply_text,
        model=model_used,
        domain=DOMAIN_NAME,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )


# ============================================================
# 8. Entry Point
# ============================================================

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        reload=True,
    )
