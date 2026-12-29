# Isolated Ollama-on-agent-host compatibility (no production employee switch)

Prerequisites: DBL-0341 applied; Service stack rebuilt with `deploy/agent-host/docker-compose.yml` (agent-host on `tw-inference` + `/etc/techwheels/inference-service.env`).

1. **Clone one employee** in AI Control Centre (e.g. duplicate PV Accident Job Card → name `PV JC Ollama compat`). Set provider **Self-Hosted AI / Ollama**, model `qwen3:8b`, bind **Techwheels Local AI Server 01**, leave **Paused**.
2. **Read-only browser task:** queue `input.read_only=true`, instruction to open DMS login page and return `browser_snapshot` title only. Expect `ai_os_activity` tool rows like production Claude tasks.
3. **Knowledge:** instruction that requires `search_knowledge` with a long question; confirm tool returns rows (compact/plain fallback) before answer.
4. **Structured JSON:** `engine_config.response_schema` on the clone; verify finish + `ai_os_usage` row (`tokens_per_second`, `duration_ms`).
5. **Estimate clone (optional):** duplicate EV Estimate → `qwen3-vl:4b`; read-only task with `see_estimate_pictures` on a fixture card (no `save_estimate_draft`).
6. Compare **`ai_os_usage`** / **`ai_os_inference_performance`** to recent Claude tasks on the same employee type.

Rollback: set clone back to Claude Code or archive; production four employees unchanged.