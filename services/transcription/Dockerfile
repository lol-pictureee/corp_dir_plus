# Dockerfile for Whisper Python Service
FROM python:3.12-slim AS base

WORKDIR /app

# Install system dependencies for audio processing
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsndfile1 \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Copy requirements first (for better layer caching)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Expose port and set environment defaults
ENV PYTHONUNBUFFERED=1
ENV WHISPER_MODEL=base
ENV WHISPER_CPU_MODE=true

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8081/health')" || exit 1

CMD ["python", "app.py"]

FROM base AS whisperx
COPY requirements-whisperx.txt .
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu \
      torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0 \
    && pip install --no-cache-dir -r requirements.txt -r requirements-whisperx.txt \
    && pip check
# WhisperX uses Punkt for sentence boundaries, including when model weights are offline.
RUN python -m nltk.downloader -d /usr/local/share/nltk_data punkt_tab \
    && python -c "import nltk; nltk.data.find('tokenizers/punkt_tab/english/')"
ENV WHISPERX_ENABLED=1
COPY app.py diarization.py ./

FROM base AS default
COPY app.py diarization.py ./
