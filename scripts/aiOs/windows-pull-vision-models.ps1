# Run on Techwheels Local AI Server 01 (Windows, RTX 3070 8 GB).
# Installs instruction-tuned vision models; keeps qwen3:8b for job cards.
# After pull: AI Providers -> Check on "Techwheels Local AI Server 01".
$ErrorActionPreference = 'Stop'
ollama pull qwen3-vl:4b-instruct
ollama pull qwen2.5vl:3b
ollama list
Write-Host 'Done. Optional smoke: ollama run qwen3-vl:4b-instruct "Describe this image in one sentence."'