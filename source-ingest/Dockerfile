FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MALLOC_ARENA_MAX=2 \
    OMP_NUM_THREADS=2 \
    MKL_NUM_THREADS=2 \
    OPENBLAS_NUM_THREADS=2 \
    HF_HOME=/var/cache/referat-models/huggingface \
    EASYOCR_MODULE_PATH=/var/cache/referat-models/easyocr \
    TORCH_HOME=/var/cache/referat-models/torch

RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    curl \
    fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir "poetry>=1.8,<2.0" \
  && poetry config virtualenvs.create false

WORKDIR /app

COPY pyproject.toml README.md ./
COPY poetry.loc[k] ./

RUN poetry install --without dev --no-root --no-interaction

COPY src ./src
RUN poetry install --only-root --no-interaction \
  && useradd --create-home --shell /bin/bash appuser \
  && mkdir -p /var/lib/referat/artifacts /var/cache/referat-models \
  && chown -R appuser:appuser /app /var/lib/referat/artifacts /var/cache/referat-models

USER appuser

ENV PORT=8001 \
    HOST=0.0.0.0 \
    ARTIFACT_STORAGE_DIR=/var/lib/referat/artifacts

EXPOSE 8001

CMD ["uvicorn", "source_ingest.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8001"]

FROM runtime AS test

USER root
RUN poetry install --only dev --no-root --no-interaction
COPY tests ./tests
RUN chown -R appuser:appuser /app

USER appuser
CMD ["sh", "-c", "ruff check src tests && pytest -v"]
