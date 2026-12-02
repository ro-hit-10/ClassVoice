"""All settings come from environment variables (.env). Defaults keep the
app bootable with no .env and no keys."""

from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_PREFIXES = ("your-", "your_", "<", "changeme", "xxx")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # app
    app_name: str = "ClassVoice"
    port: int = 3000
    app_timezone: str = "Asia/Kolkata"
    public_dir: str = "public"

    # database
    database_url: str = "postgresql://classvoice:classvoice@localhost:5432/classvoice"
    seed_demo_data: bool = True

    # languages
    supported_languages: str = "en-IN,hi-IN,mr-IN"
    default_language: str = "en-IN"
    ui_language: str = "en-IN"
    browser_stt_language: str = "en-IN"

    # agent brain (any LangChain chat model provider)
    llm_provider: str = "google_genai"
    llm_model: str = Field(default="", alias="GEMINI_MODEL")
    gemini_api_key: str = ""
    llm_temperature: float = 0.1
    llm_max_retries: int = 2
    llm_timeout_seconds: int = 45
    agent_max_steps: int = 10
    agent_history_messages: int = 30
    agent_share_student_names: bool = False

    # Sarvam AI voice
    sarvam_api_key: str = ""
    sarvam_base_url: str = "https://api.sarvam.ai"
    sarvam_stt_model: str = "saaras:v4"
    sarvam_stt_mode: str = "transcribe"
    sarvam_tts_model: str = "bulbul:v3"
    sarvam_tts_speaker: str = "priya"
    sarvam_tts_pace: float = 1.0
    sarvam_timeout_seconds: int = 45

    # voice capture (sent to the browser)
    voice_max_record_seconds: int = 28
    voice_silence_stop_ms: int = 2500
    voice_auto_listen_confirm: bool = True

    # long recordings (roll-call listening): audio is cut into pieces for speech-to-text
    voice_rollcall_max_seconds: int = 300
    voice_rollcall_end_silence_ms: int = 20000
    voice_chunk_max_seconds: int = 25

    # "needs attention" thresholds (school policy, change per state/school)
    risk_consecutive_absences: int = 3
    risk_attendance_percent: int = 75
    risk_marks_percent: int = 35
    risk_window_days: int = 30
    syllabus_margin_percent: int = 10

    # minutes a teacher saves per record vs. paper (used for the "time saved" counter)
    minutes_saved: str = "attendance=5,marks_entry=0.5,achievement=4,note=2,lesson=4,document=15,message=3,circular=10"

    # mid-day meal (PM POSHAN): meals served = students present
    meals_enabled: bool = True

    # school portal sync
    demo_portal_enabled: bool = True
    portal_sync_url: str = ""
    portal_api_token: str = "demo-portal-token"
    portal_auto_sync: bool = True
    portal_sync_interval_seconds: int = 5
    portal_sync_max_attempts: int = 10

    # When set (e.g. https://classvoice-us.onrender.com), this instance only redirects every
    # request there: used to keep an old address working after moving the app.
    redirect_to: str = ""

    @property
    def redirect_target(self) -> str:
        url = self.redirect_to.strip().rstrip("/")
        return url if url.startswith(("https://", "http://")) else ""

    @field_validator("gemini_api_key", "sarvam_api_key")
    @classmethod
    def ignore_placeholders(cls, v: str) -> str:
        v = (v or "").strip()
        return "" if v.lower().startswith(PLACEHOLDER_PREFIXES) else v

    @property
    def languages(self) -> list[str]:
        return [x.strip() for x in self.supported_languages.split(",") if x.strip()]

    @property
    def minutes_saved_map(self) -> dict[str, float]:
        out = {}
        for part in self.minutes_saved.split(","):
            key, _, value = part.partition("=")
            try:
                out[key.strip()] = float(value)
            except ValueError:
                continue
        return out

    @property
    def model_name(self) -> str:
        return self.llm_model or "gemini-flash-latest"

    @property
    def assistant_ready(self) -> bool:
        return bool(self.gemini_api_key) if self.llm_provider == "google_genai" else True

    @property
    def sarvam_enabled(self) -> bool:
        return bool(self.sarvam_api_key)

    @property
    def sync_url(self) -> str:
        return self.portal_sync_url or f"http://127.0.0.1:{self.port}/portal/api/records"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
