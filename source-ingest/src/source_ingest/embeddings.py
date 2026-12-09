import threading
from abc import ABC, abstractmethod
from typing import Any


class EmbeddingProvider(ABC):
    """Abstract interface for dense text embedding providers."""

    @property
    @abstractmethod
    def model_name(self) -> str: ...

    @property
    @abstractmethod
    def dim(self) -> int: ...

    @property
    @abstractmethod
    def is_loaded(self) -> bool: ...

    @abstractmethod
    def preload(self) -> None: ...

    @abstractmethod
    def embed_passages(self, texts: list[str]) -> list[list[float]]: ...

    @abstractmethod
    def embed_queries(self, queries: list[str]) -> list[list[float]]: ...


class SentenceTransformerEmbedder(EmbeddingProvider):
    """Thread-safe lazy loader for intfloat/multilingual-e5-small (384-dim)."""

    def __init__(
        self,
        *,
        model_name: str = "intfloat/multilingual-e5-small",
        device: str = "cpu",
        dim: int = 384,
    ) -> None:
        self._model_name = model_name
        self._device = device
        self._dim = dim
        self._model: Any = None
        self._lock = threading.Lock()

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def dim(self) -> int:
        return self._dim

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def _get_model(self) -> Any:
        if self._model is not None:
            return self._model
        with self._lock:
            if self._model is None:
                # Optional ml group + heavy PyTorch/transformers import (>500ms); keep lazy
                from sentence_transformers import SentenceTransformer

                self._model = SentenceTransformer(self._model_name, device=self._device)
        return self._model

    def preload(self) -> None:
        self._get_model()

    def _encode(self, items: list[str], prefix: str) -> list[list[float]]:
        if not items:
            return []
        model = self._get_model()
        prefixed = [f"{prefix}{text}" for text in items]
        vectors = model.encode(
            prefixed,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )
        result: list[list[float]] = vectors.tolist()
        if result and len(result[0]) != self._dim:
            raise ValueError(
                f"Expected embedding dim {self._dim} from {self._model_name}, got {len(result[0])}"
            )
        return result

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        return self._encode(texts, prefix="passage: ")

    def embed_queries(self, queries: list[str]) -> list[list[float]]:
        return self._encode(queries, prefix="query: ")
