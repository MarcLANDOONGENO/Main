# Planifie la sauvegarde chaque jour a 18 h 30. Si l'ordinateur est eteint a cette heure,
# elle se lance des qu'il est rallume. A lancer une seule fois, dans PowerShell :
#   powershell -ExecutionPolicy Bypass -File installer-windows.ps1
$Script = Join-Path $PSScriptRoot "sauvegarde-windows.ps1"
$Jeton = Join-Path $PSScriptRoot "jeton.txt"
if (-not (Test-Path $Jeton)) { Write-Host "Creez d'abord jeton.txt a cote de ce script."; exit 1 }
# Seul votre compte Windows peut lire le jeton.
icacls $Jeton /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Script`""
$Declencheur = New-ScheduledTaskTrigger -Daily -At "18:30"
$Reglages = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName "KangaPlace - sauvegarde fiches" -Action $Action -Trigger $Declencheur -Settings $Reglages -Force | Out-Null
Write-Host "Sauvegarde planifiee chaque jour a 18 h 30."
Write-Host "Test immediat :"
Start-ScheduledTask -TaskName "KangaPlace - sauvegarde fiches"
