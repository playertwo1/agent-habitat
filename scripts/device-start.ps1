$ErrorActionPreference = "Stop"
# H1.2 — sobe o acesso só leitura da placa (serviço separado; o app do Habitat continua só em 127.0.0.1).
# Primeiro uso: node scripts\habitat-device-service.js --gerar-credencial ; depois --ativar.
$repoRoot = Split-Path -Parent $PSScriptRoot
$script = Join-Path $repoRoot "scripts\habitat-device-service.js"
if (-not (Test-Path $script)) { Write-Error "Serviço não encontrado: $script"; exit 1 }

if ($env:AGENT_HABITAT_DEVICE_HOST -eq "0.0.0.0") {
  Write-Error "AGENT_HABITAT_DEVICE_HOST=0.0.0.0 é recusado por segurança. Use o IPv4 da rede local."
  exit 1
}
if (-not $env:AGENT_HABITAT_DEVICE_HOST) {
  $ip = Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue |
    Sort-Object RouteMetric, InterfaceMetric |
    ForEach-Object { Get-NetIPAddress -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.AddressState -eq "Preferred" -and $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -ne "127.0.0.1" } } |
    Select-Object -First 1 -ExpandProperty IPAddress
  if ($ip) { $env:AGENT_HABITAT_DEVICE_HOST = $ip }
}
& node $script
exit $LASTEXITCODE
