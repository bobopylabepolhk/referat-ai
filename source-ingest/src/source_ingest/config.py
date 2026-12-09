from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from source_ingest.schemas import OcrMode


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    port: int = Field(default=8001, ge=1, le=65535)
    host: str = "0.0.0.0"
    log_level: str = "info"

    artifact_storage_dir: Path = Field(default_factory=lambda: Path("/var/lib/referat/artifacts"))
    max_upload_mb: int = Field(default=50, ge=1, le=500)

    embedding_model: str = "intfloat/multilingual-e5-small"
    embedding_device: str = "cpu"
    embedding_dim: int = 384
    chunk_max_tokens: int = Field(default=450, ge=64, le=500)

    ocr_default_mode: OcrMode = "auto"
    ocr_low_text_threshold: int = Field(default=40, ge=0)
    ocr_languages: str = "ru,en"

    enable_crossref_lookup: bool = True
    crossref_timeout_seconds: float = Field(default=5.0, gt=0.1, le=30.0)
    crossref_mailto: str = ""

    preload_models: bool = False
    quote_fuzzy_threshold: float = Field(default=0.85, ge=0.5, le=1.0)

    @field_validator("artifact_storage_dir", mode="before")
    @classmethod
    def _coerce_path(cls, value: str | Path) -> Path:
        return Path(value)

    @property
    def max_upload_bytes(self) -> int:
        return self.max_upload_mb * 1024 * 1024

    def parse_ocr_languages(self) -> list[str]:
        langs = [part.strip() for part in self.ocr_languages.split(",") if part.strip()]
        return langs or ["ru", "en"]
