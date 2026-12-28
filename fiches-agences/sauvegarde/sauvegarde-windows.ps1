# Sauvegarde quotidienne des fiches agences KangaPlace sur cet ordinateur (Windows).
# Remplissez les deux lignes ci-dessous, puis lancez installer-windows.ps1 une seule fois.
$Serveur = "https://fiches.kangaplace.com"
$Dossier = "$env:USERPROFILE\Documents\KangaPlace\Sauvegardes fiches"
$GarderJours = 60

$ErrorActionPreference = "Stop"
$FichierJeton = Join-Path $PSScriptRoot "jeton.txt"
$Journal = Join-Path $Dossier "journal.txt"
New-Item -ItemType Directory -Force -Path $Dossier | Out-Null

function Ecrire($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -Path $Journal -Encoding UTF8 }

try {
    if (-not (Test-Path $FichierJeton)) { throw "Fichier jeton.txt introuvable a cote du script." }
    if (-not $Serveur.StartsWith("https://")) { throw "L'adresse du serveur doit commencer par https://" }
    $Jeton = (Get-Content $FichierJeton -Raw).Trim()
    $Nom = "kangaplace-fiches-$(Get-Date -Format 'yyyy-MM-dd').zip"
    $Cible = Join-Path $Dossier $Nom
    $Tmp = "$Cible.part"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri "$Serveur/api/sauvegarde" -Headers @{ Authorization = "Bearer $Jeton" } -OutFile $Tmp -UseBasicParsing -TimeoutSec 600
    if ((Get-Item $Tmp).Length -lt 100) { throw "Archive recue vide." }
    Move-Item -Force $Tmp $Cible
    Ecrire "OK  $Nom  $([math]::Round((Get-Item $Cible).Length / 1MB, 2)) Mo"
    Get-ChildItem $Dossier -Filter "kangaplace-fiches-*.zip" |
        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$GarderJours) } |
        Remove-Item -Force
}
catch {
    Ecrire "ECHEC  $($_.Exception.Message)"
    if (Test-Path "$Cible.part") { Remove-Item -Force "$Cible.part" }
    exit 1
}
