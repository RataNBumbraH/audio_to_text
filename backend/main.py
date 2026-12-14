import logging
import os
import tempfile
import time
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from google import genai

from prompt.prompt import MODE_PROMPTS, SYSTEM_PROMPT

load_dotenv()

API_KEY = os.getenv("GEMINI_API_KEY")
MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
FRONTEND_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "FRONTEND_ORIGINS",
        "http://localhost:5173,http://localhost:3000,https://audio-to-text-hazel.vercel.app"
    ).split(",")
    if origin.strip()
]

MAX_FILE_MB = 500
CHUNK_SIZE = 1024 * 1024

MIME_TYPES = {
    ".mp3": "audio/mp3",
    ".wav": "audio/wav",
    ".m4a": "audio/m4a",
    ".mp4": "audio/m4a",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".flac": "audio/flac",
    ".aiff": "audio/aiff",
    ".webm": "audio/webm",
    ".mpeg": "audio/mpeg",
}

if not API_KEY:
    raise RuntimeError("GEMINI_API_KEY is missing. Add it to backend/.env")

client = genai.Client(api_key=API_KEY)
logger = logging.getLogger("uvicorn.error")  # shows in the uvicorn terminal

app = FastAPI(title="Audio to Text API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in FRONTEND_ORIGINS],
    allow_methods=["*"],
    allow_headers=["*"],
)


def save_to_temp(upload: UploadFile, suffix: str) -> str:
    """Copy the upload to a temporary file and enforce the size limit."""
    size = 0
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    try:
        with tmp:
            while chunk := upload.file.read(CHUNK_SIZE):
                size += len(chunk)
                if size > MAX_FILE_MB * CHUNK_SIZE:
                    raise HTTPException(413, f"File is larger than {MAX_FILE_MB} MB.")
                tmp.write(chunk)
        if size == 0:
            raise HTTPException(400, "The file is empty.")
    except Exception:
        os.remove(tmp.name)
        raise
    return tmp.name


def transcribe_with_gemini(path: str, mime_type: str, prompt: str) -> str:
    size_mb = os.path.getsize(path) / CHUNK_SIZE
    start = time.perf_counter()
    uploaded = client.files.upload(file=path, config={"mime_type": mime_type})
    logger.info("Upload of %.1f MB took %.1fs", size_mb, time.perf_counter() - start)
    try:
        # Large files may need a moment before Gemini can use them.
        for _ in range(150):
            if uploaded.state != "PROCESSING":
                break
            time.sleep(2)
            uploaded = client.files.get(name=uploaded.name)
        if uploaded.state in ("PROCESSING", "FAILED"):
            raise RuntimeError("Gemini could not process the file.")

        start = time.perf_counter()
        interaction = client.interactions.create(
            model=MODEL,
            system_instruction=SYSTEM_PROMPT,
            input=[
                {"type": "text", "text": prompt},
                {"type": "audio", "uri": uploaded.uri, "mime_type": mime_type},
            ],
            generation_config={"thinking_level": "low"},  # faster replies
            store=False,
        )
        logger.info("Transcription took %.1fs", time.perf_counter() - start)
        return (interaction.output_text or "").strip()
    finally:
        try:
            client.files.delete(name=uploaded.name)
        except Exception:
            logger.warning("Could not delete uploaded file %s", uploaded.name)


@app.get("/api/health")
def health():
    return {"status": "ok", "model": MODEL}


# A normal "def" lets FastAPI run this slow, blocking work in a thread pool.
@app.post("/api/transcribe")
def transcribe(
    file: UploadFile = File(...),
    mode: str = Form("clean"),
    language: str = Form(""),
):
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in MIME_TYPES:
        raise HTTPException(
            400, f"Unsupported file type. Allowed: {', '.join(sorted(MIME_TYPES))}"
        )
    if mode not in MODE_PROMPTS:
        raise HTTPException(400, "Invalid transcription mode.")

    prompt = MODE_PROMPTS[mode]
    if language.strip():
        prompt += f" The spoken language is mainly {language.strip()[:40]}."

    path = save_to_temp(file, suffix)
    try:
        text = transcribe_with_gemini(path, MIME_TYPES[suffix], prompt)
    except Exception:
        logger.exception("Transcription failed")
        raise HTTPException(502, "Gemini request failed. Check the backend terminal.")
    finally:
        os.remove(path)

    if not text:
        raise HTTPException(502, "Gemini returned an empty response. Try again.")

    return {"filename": file.filename, "text": text}