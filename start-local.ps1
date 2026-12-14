# Script de Inicialização Rápida Local — PermaPlan + PermaTrack (Zero Docker Necessário)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "🚀 Subindo Serviço Cognitivo IA do PermaTrack (:8090)..." -ForegroundColor Cyan
$IaProc = Start-Process -FilePath "$Root\services\ia-permatrack\.venv\Scripts\python.exe" `
  -ArgumentList "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8090" `
  -WorkingDirectory "$Root\services\ia-permatrack" -PassThru -WindowStyle Minimized

Write-Host "⚡ Subindo Core Backend Golang 1.26 (:8080)..." -ForegroundColor Green
$env:PORT = "8080"
$env:IA_SERVICE_URL = "http://127.0.0.1:8090"
$env:AUTH_MODE = "development"
$env:AUTH_ALLOW_HEADER_SWITCH = "true"
$GoProc = Start-Process -FilePath "$Root\apps\api-go\bin\permaplan-api.exe" `
  -WorkingDirectory "$Root\apps\api-go" -PassThru -WindowStyle Minimized

Write-Host "🎨 Subindo Frontend React 19 Design System Grupo Permaneo (http://localhost:5173)..." -ForegroundColor Yellow
try {
  Set-Location "$Root\apps\web"
  npm run dev -- --host 127.0.0.1 --port 5173
} finally {
  Write-Host "`nEncerrando serviços de backend..." -ForegroundColor DarkGray
  if ($GoProc -and !$GoProc.HasExited) { Stop-Process -Id $GoProc.Id -Force -ErrorAction SilentlyContinue }
  if ($IaProc -and !$IaProc.HasExited) { Stop-Process -Id $IaProc.Id -Force -ErrorAction SilentlyContinue }
}
