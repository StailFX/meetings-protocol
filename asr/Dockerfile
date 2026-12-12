# Replica ASR worker: GigaAM v4 RNN-T on CPU. Weights are mounted at /models, not baked in.
FROM python:3.10-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt \
    && apt-get purge -y git && apt-get autoremove -y

COPY asr_service ./asr_service

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    ASR_WEIGHTS_DIR=/models \
    ASR_AUDIO_DIR=/data/audio \
    ASR_THREADS=2 \
    OMP_NUM_THREADS=2

USER 10001:10001
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "asr_service.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
