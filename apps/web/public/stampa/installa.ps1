<#
  Le Palme Stampa - installazione completa per Windows.

  Non serve installare niente prima: questo script scarica il motore Node.js portatile dal sito
  ufficiale (nodejs.org, con verifica dell'impronta SHA-256), scarica il programma Le Palme Stampa,
  lo collega a Le Palme Pub con la chiave del computer e lo installa perche' parta a ogni accensione.

  Lo avvia il file "Installa Le Palme Stampa.cmd" scaricato dal gestionale (Stampanti).
#>
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Chiave,
  [string]$Cartella = (Join-Path $env:ProgramData 'Le Palme Stampa'),
  [string]$NodeDist = 'https://nodejs.org/dist/latest-v24.x',
  # Windows a 32 bit: Node.js 22 (LTS) e' l'ultima versione pubblicata anche a 32 bit.
  [string]$NodeDist32 = 'https://nodejs.org/dist/latest-v22.x',
  [switch]$SenzaAvvioAutomatico
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Passo([string]$testo) {
  Write-Host ''
  Write-Host "==> $testo" -ForegroundColor Cyan
}

function Fallito([string]$testo) {
  Write-Host ''
  Write-Host "ERRORE: $testo" -ForegroundColor Red
  exit 1
}

# Native programs: their messages must not stop the script, their exit code decides.
function Esegui([scriptblock]$comando) {
  $prima = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $comando } finally { $ErrorActionPreference = $prima }
}

Write-Host 'Le Palme Stampa - installazione' -ForegroundColor White
$Server = $Server.TrimEnd('/')
if ($Chiave -notlike 'dps_*') { Fallito 'Chiave non valida: scarica di nuovo l''installazione dal gestionale (Stampanti).' }

New-Item -ItemType Directory -Force -Path $Cartella | Out-Null
$nodeDir = Join-Path $Cartella 'node'
$node = Join-Path $nodeDir 'node.exe'

# ------------------------------------------------------------------ 1. Node.js engine (portable)
$scaricaNode = $true
if (Test-Path $node) {
  $versione = Esegui { & $node --version 2>$null }
  if ("$versione" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 18) {
    $scaricaNode = $false
    Passo "Motore Node.js gia' presente ($versione)"
  }
}

if ($scaricaNode) {
  Passo 'Scarico il motore Node.js dal sito ufficiale (circa 30 MB, solo la prima volta)'
  $arm = $env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64'
  if ($arm) { $arch = 'arm64' }
  elseif ([Environment]::Is64BitOperatingSystem) { $arch = 'x64' }
  else {
    $arch = 'x86'
    $NodeDist = $NodeDist32
    Write-Host '    Windows a 32 bit: uso Node.js 22, l''ultima versione per 32 bit.'
  }

  try {
    $somme = (New-Object Net.WebClient).DownloadString("$NodeDist/SHASUMS256.txt")
  } catch {
    Fallito "Non riesco a raggiungere nodejs.org: controlla la connessione a internet. ($($_.Exception.Message))"
  }
  $riga = $somme -split "`n" | Where-Object { $_ -match "^[0-9a-f]{64}\s+node-v[\d.]+-win-$arch\.zip\s*$" } | Select-Object -First 1
  if (-not $riga) { Fallito "Node.js per Windows $arch non trovato su nodejs.org." }
  $null = $riga -match "^([0-9a-f]{64})\s+(node-v[\d.]+-win-$arch\.zip)"
  $impronta = $Matches[1]
  $nomeZip = $Matches[2]

  $zip = Join-Path $env:TEMP $nomeZip
  try {
    (New-Object Net.WebClient).DownloadFile("$NodeDist/$nomeZip", $zip)
  } catch {
    Fallito "Download di Node.js non riuscito: riprova. ($($_.Exception.Message))"
  }
  $calcolata = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
  if ($calcolata -ne $impronta) {
    Remove-Item $zip -Force
    Fallito 'Il file di Node.js scaricato non corrisponde all''impronta ufficiale: riprova.'
  }

  $temp = Join-Path $env:TEMP ('lepalme-node-' + [guid]::NewGuid())
  Expand-Archive -Path $zip -DestinationPath $temp -Force
  $estratta = Get-ChildItem -Path $temp -Directory | Select-Object -First 1
  if (-not $estratta) { Fallito 'Archivio di Node.js non valido.' }

  # A service already installed is stopped before its engine is replaced.
  Esegui { schtasks.exe /End /TN 'Le Palme Stampa' *> $null }
  Start-Sleep -Seconds 2
  if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
  Move-Item -Path $estratta.FullName -Destination $nodeDir
  Remove-Item $temp -Recurse -Force
  Remove-Item $zip -Force
  $versione = Esegui { & $node --version }
  Write-Host "    Node.js $versione pronto in $nodeDir"
}

# ------------------------------------------------------------------ 2. Le Palme Stampa
Passo 'Scarico Le Palme Stampa'
$programma = Join-Path $Cartella 'lepalme-stampa.mjs'
try {
  (New-Object Net.WebClient).DownloadFile("$Server/stampa/lepalme-stampa.mjs", $programma)
} catch {
  Fallito "Non riesco a scaricare il programma da $Server. ($($_.Exception.Message))"
}

# ------------------------------------------------------------------ 3. Connect, install, start
Passo 'Collego questo computer a Le Palme Pub e avvio il servizio'
$env:LEPALME_STAMPA_DIR = $Cartella
$argomenti = @($programma, 'installa', '--server', $Server, '--chiave', $Chiave)
if ($SenzaAvvioAutomatico) { $argomenti += '--senza-avvio-automatico' }
Esegui { & $node @argomenti }
if ($LASTEXITCODE -ne 0) { Fallito 'Installazione non completata: leggi il messaggio qui sopra.' }

Write-Host ''
Write-Host 'Fatto! Torna nel gestionale Le Palme Pub (Stampanti): tra pochi secondi il computer risulta' -ForegroundColor Green
Write-Host 'Collegato e compaiono le stampanti trovate in rete.' -ForegroundColor Green
