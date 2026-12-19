"""App settings loaded from environment variables (or a local .env file).

Secrets live only here, on the server. Nothing in this module is ever sent to the browser.
"""
from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    APP_PIN: str = Field(min_length=8)
    SESSION_SECRET: str = Field(min_length=32)
    DATABASE_URL: str
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"
    AI_MODE: Literal["live", "mock", "fail"] = "mock"
    APP_ENV: Literal["local", "test", "production"] = "local"
    SESSION_MAX_AGE_SECONDS: int = 12 * 60 * 60

    @property
    def cookie_secure(self) -> bool:
        return self.APP_ENV == "production"


@lru_cache
def get_settings() -> Settings:
    # Raises a clear validation error at startup if a required var is missing.
    return Settings()
