# Libera o Placar na rede local (porta 5173) para o celular conectar no Wi-Fi.
# O Windows bloqueia conexoes de entrada de outros aparelhos por padrao; sem
# esta regra o app no celular fica em "tela preta" tentando um IP que nao responde.
#
# Uso (precisa de janela de Administrador):
#   powershell -ExecutionPolicy Bypass -File scripts\firewall.ps1
#
# Remover:
#   Remove-NetFirewallRule -DisplayName "Placar 5173"

param(
  [int]$Port = $(if ($env:PORT) { [int]$env:PORT } else { 5173 })
)

$ErrorActionPreference = "Stop"
$name = "Placar $Port"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  throw "Abra o PowerShell como Administrador e rode de novo."
}

Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule

New-NetFirewallRule -DisplayName $name `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
  -Profile Any -Description "Placar: celular na mesma rede" | Out-Null

$ips = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
  Select-Object -ExpandProperty IPAddress

Write-Host "Porta $Port liberada na rede local (todos os perfis: o Windows costuma marcar o Wi-Fi como publico)." -ForegroundColor Green
foreach ($ip in $ips) { Write-Host "  http://${ip}:$Port" -ForegroundColor White }
