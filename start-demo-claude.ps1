# Starts the demo with Claude. The key is typed hidden, kept only in memory and never saved.
Set-Location $PSScriptRoot
$secure = Read-Host "Paste your Claude API key (input is hidden)" -AsSecureString
$env:ANTHROPIC_API_KEY = [System.Net.NetworkCredential]::new("", $secure).Password
try {
    python -m uvicorn app.main:app --port 8032
} finally {
    Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
}
