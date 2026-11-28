# Execute com ponto: . .\codigo\carga\preparar-http-integracao.ps1
# Credenciais locais são protegidas por DPAPI do usuário Windows e não são exibidas.
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$taskDir = Join-Path $taskRoot 'codigo\.carga-local'
$taskFile = Join-Path $taskDir 'http-integracao-credenciais.json'
if (-not $env:INTEGRATION_ADMIN_DATABASE_URL -or -not $env:INTEGRATION_PG_CA_CERT_PATH) { throw 'Configure as variáveis administrativas de integração e CA na sessão existente.' }
New-Item -ItemType Directory -Path $taskDir -Force | Out-Null
function New-TaskSecret {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return ([BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant())
}
function Unprotect-TaskSecret([string]$cipher) {
  $secure = ConvertTo-SecureString $cipher
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
if (-not (Test-Path -LiteralPath $taskFile)) {
  $salasNew = New-TaskSecret
  $usuariosNew = New-TaskSecret
  $payload = @{ versao = 1; salas = (ConvertFrom-SecureString (ConvertTo-SecureString $salasNew -AsPlainText -Force)); usuarios = (ConvertFrom-SecureString (ConvertTo-SecureString $usuariosNew -AsPlainText -Force)) } | ConvertTo-Json -Compress
  $stream = [System.IO.File]::Open($taskFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  try { $writer = New-Object System.IO.StreamWriter($stream); try { $writer.Write($payload) } finally { $writer.Dispose() } } finally { $stream.Dispose() }
  $salasNew = $null; $usuariosNew = $null; $payload = $null
}
$stored = Get-Content -LiteralPath $taskFile -Raw | ConvertFrom-Json
if ($stored.versao -ne 1 -or -not $stored.salas -or -not $stored.usuarios) { throw 'Arquivo local de credenciais inválido; não será sobrescrito.' }
$env:BOOTSTRAP_SALAS_PASSWORD = Unprotect-TaskSecret $stored.salas
$env:BOOTSTRAP_USUARIOS_PASSWORD = Unprotect-TaskSecret $stored.usuarios
try {
  & node (Join-Path $PSScriptRoot 'bootstrap-http-integracao.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Bootstrap não concluído. Credenciais locais foram preservadas; não rotacione roles existentes.' }
  $admin = [Uri]$env:INTEGRATION_ADMIN_DATABASE_URL
  if ($admin.Host -ne '127.0.0.1' -or $admin.Port -ne 55432 -or $admin.AbsolutePath -ne '/postgres') { throw 'Destino administrativo incompatível.' }
  $env:INTEGRATION_SALAS_DATABASE_URL = 'postgresql://salas_app:' + $env:BOOTSTRAP_SALAS_PASSWORD + '@127.0.0.1:55432/postgres'
  $env:INTEGRATION_USUARIOS_DATABASE_URL = 'postgresql://usuarios_app_local:' + $env:BOOTSTRAP_USUARIOS_PASSWORD + '@127.0.0.1:55432/postgres'
  Write-Host 'URLs locais de Salas e Usuários configuradas nesta sessão; nenhum segredo foi exibido.'
} finally {
  Remove-Item Env:BOOTSTRAP_SALAS_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:BOOTSTRAP_USUARIOS_PASSWORD -ErrorAction SilentlyContinue
}
