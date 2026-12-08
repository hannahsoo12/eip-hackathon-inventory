# Starts the demo at http://localhost:8032
Set-Location $PSScriptRoot
python -m uvicorn app.main:app --port 8032
