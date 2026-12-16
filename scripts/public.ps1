# Abre o Placar para fora de casa (4G ou qualquer Wi-Fi), sem abrir porta no roteador.
#
# Dois modos:
#
# 1) TUNEL NOMEADO (endereco FIXO, nao muda nunca) - recomendado.
#    No painel do Cloudflare (Zero Trust > Networks > Tunnels) crie um tunel e
#    aponte um hostname (ex.: placar.seudominio.com) para http://127.0.0.1:5173.
#    Depois defina as variaveis e rode este script:
#      $env:CLOUDFLARE_TUNNEL_TOKEN = "eyJ..."
#      $env:PUBLIC_URL = "https://placar.seudominio.com"
#      powershell -ExecutionPolicy Bypass -File scripts\public.ps1
#
# 2) TUNEL RAPIDO (sem conta, endereco muda a cada inicio).
#    powershell -ExecutionPolicy Bypass -File scripts\public.ps1
#
# O servidor precisa estar rodando (node server.js) em outra janela.

param(
  [int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 5173 }),
  [string]$Bin = "$env:LOCALAPPDATA\Temp\opencode\tools\cloudflared.exe"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$urlFile = Join-Path $root "public-url.txt"
$log = Join-Path $env:TEMP "placar-cloudflared.log"

$token = $env:CLOUDFLARE_TUNNEL_TOKEN
$fixedUrl = if ($env:PUBLIC_URL) { $env:PUBLIC_URL.Trim().TrimEnd("/") } else { "" }

Write-Host ""
Write-Host "Placar - acesso fora de casa" -ForegroundColor Cyan
Write-Host ""

try {
  Invoke-WebRequest -Uri "http://127.0.0.1:$Port/" -UseBasicParsing -TimeoutSec 5 | Out-Null
} catch {
  throw "O servidor local nao respondeu em http://127.0.0.1:$Port. Rode 'node server.js' antes."
}

if (-not (Test-Path $Bin)) {
  New-Item -ItemType Directory -Force -Path (Split-Path $Bin) | Out-Null
  Write-Host "Baixando o cloudflared (so na primeira vez)..." -ForegroundColor DarkGray
  Invoke-WebRequest -Uri "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe" `
    -OutFile $Bin -UseBasicParsing -TimeoutSec 900
}

function Test-Public([string]$url) {
  try {
    Invoke-WebRequest -Uri "$url/manifest.webmanifest" -UseBasicParsing -TimeoutSec 20 | Out-Null
    return $true
  } catch {
    return $false
  }
}

# --- Modo 1: tunel nomeado (endereco fixo) ---------------------------------
if ($token) {
  if (-not $fixedUrl) {
    throw "Com CLOUDFLARE_TUNNEL_TOKEN defina tambem PUBLIC_URL com o hostname do tunel (ex.: https://placar.seudominio.com)."
  }

  if (Test-Public $fixedUrl) {
    Set-Content -Path $urlFile -Value $fixedUrl -Encoding ascii
    Write-Host "Endereco fixo ja esta ativo: $fixedUrl" -ForegroundColor Green
    Write-Host "Nada a fazer. Mantenha o tunel rodando; o endereco nao muda." -ForegroundColor DarkGray
    exit 0
  }

  Remove-Item $log -ErrorAction SilentlyContinue
  Write-Host "Abrindo tunel nomeado (endereco fixo: $fixedUrl)..." -ForegroundColor DarkGray
  $proc = Start-Process -FilePath $Bin -ArgumentList @(
    "tunnel", "--no-autoupdate", "run", "--token", $token,
    "--logfile", $log, "--loglevel", "info"
  ) -PassThru -WindowStyle Hidden

  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 2
    if (Test-Public $fixedUrl) { break }
    if ($proc.HasExited) { break }
  }

  if (-not (Test-Public $fixedUrl)) {
    throw "O tunel nomeado nao respondeu em $fixedUrl. Veja o log: $log"
  }

  Set-Content -Path $urlFile -Value $fixedUrl -Encoding ascii
  Write-Host "Tunel pronto: $fixedUrl" -ForegroundColor Green
  Write-Host "Este endereco e permanente: o app nao precisa ser trocado de novo." -ForegroundColor Green
  Write-Host ""
  Write-Host "Mantenha esta janela aberta. Ctrl+C encerra o tunel." -ForegroundColor DarkGray
  try { Wait-Process -Id $proc.Id } finally {
    if ($proc -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
  }
  exit 0
}

# --- Modo 2: tunel rapido (endereco muda a cada inicio) --------------------
if (Test-Path $urlFile) {
  $existing = (Get-Content $urlFile -Raw).Trim()
  if ($existing -match "^https://[a-z0-9-]+\.trycloudflare\.com$") {
    if (Test-Public $existing) {
      Write-Host "Tunel ja esta ativo: $existing" -ForegroundColor Green
      Write-Host ""
      Write-Host "Nada a fazer. Mantenha o processo atual aberto; Ctrl+C nele encerra o tunel." -ForegroundColor DarkGray
      Write-Host "Para um endereco que nunca muda, use o tunel nomeado (veja o topo deste arquivo)." -ForegroundColor DarkGray
      exit 0
    }
    Write-Host "Tunel anterior nao respondeu; abrindo um novo..." -ForegroundColor DarkGray
  }
}

Remove-Item $log -ErrorAction SilentlyContinue
$proc = Start-Process -FilePath $Bin -ArgumentList @(
  "tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate",
  "--logfile", $log, "--loglevel", "info"
) -PassThru -WindowStyle Hidden

$url = $null
try {
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $log) {
      $hit = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -AllMatches -ErrorAction SilentlyContinue |
        Select-Object -First 1
      if ($hit) { $url = $hit.Matches[0].Value; break }
    }
    if ($proc.HasExited) { break }
  }

  if (-not $url) {
    throw "Nao consegui obter o endereco publico. Log: $log"
  }

  Set-Content -Path $urlFile -Value $url -Encoding ascii

  Write-Host "Endereco publico (4G ou qualquer Wi-Fi):" -ForegroundColor Green
  Write-Host "  $url" -ForegroundColor White
  Write-Host ""
  Write-Host "No app: toque na engrenagem da barra > cole o endereco > Conectar."
  Write-Host "No navegador: abra o endereco acima e use 'Instalar aplicativo'."
  Write-Host ""

  # A primeira requisicao a um tunel novo pode demorar ~1 min na borda do Cloudflare.
  # Aquecer aqui evita que o app fique esperando na primeira abertura.
  Write-Host "Aquecendo o tunel..." -ForegroundColor DarkGray
  for ($i = 0; $i -lt 6; $i++) {
    if (Test-Public $url) {
      Write-Host "Tunel pronto." -ForegroundColor Green
      break
    }
    Start-Sleep -Seconds 3
  }

  Write-Host ""
  Write-Host "Mantenha esta janela aberta. Ctrl+C encerra o tunel." -ForegroundColor DarkGray
  Write-Host "O endereco muda cada vez que o tunel inicia; o app guarda o ultimo usado." -ForegroundColor DarkGray
  Write-Host ""

  Wait-Process -Id $proc.Id
} finally {
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }
}
