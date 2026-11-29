param(
    [ValidateSet('ssh', 'gpg')]
    [string]$Format = 'ssh',
    [string]$SigningKeyPath = "$env:USERPROFILE\.ssh\id_ed25519.pub",
    [switch]$EnableLocally
)

$ErrorActionPreference = 'Stop'
Write-Output "Configuring AirSafe Schools Signed Commits helper (Format=$Format)..."

if ($Format -eq 'ssh') {
    if (-not (Test-Path $SigningKeyPath)) {
        Write-Output "No SSH public key found at $SigningKeyPath."
        Write-Output "Generate one cleanly with:"
        Write-Output "  ssh-keygen -t ed25519 -C `"bd.jewel27@gmail.com`" -f `"$env:USERPROFILE\.ssh\id_ed25519`""
        Write-Output "Then add id_ed25519.pub on GitHub as a Signing Key, and run:"
        Write-Output "  .\scripts\setup-signed-commits.ps1 -Format ssh -EnableLocally"
        return
    }
    if ($EnableLocally) {
        git config --local gpg.format ssh
        git config --local user.signingkey $SigningKeyPath
        git config --local commit.gpgsign true
        git config --local tag.gpgsign true
        Write-Output "Enabled SSH commit & tag signing in local .git/config using $SigningKeyPath"
    }
} else {
    $gpgExe = if (Get-Command gpg -ErrorAction SilentlyContinue) { 'gpg' } elseif (Test-Path 'C:\Program Files\Git\usr\bin\gpg.exe') { 'C:\Program Files\Git\usr\bin\gpg.exe' } else { $null }
    if (-not $gpgExe) {
        throw "GPG executable not found. Use -Format ssh or install Gpg4win."
    }
    if ($EnableLocally) {
        git config --local gpg.program $gpgExe
        git config --local commit.gpgsign true
        git config --local tag.gpgsign true
        Write-Output "Enabled GPG commit & tag signing in local .git/config (ensure user.signingkey is set)."
    }
}

git config --local --list | Select-String -Pattern "gpg|signing|commit\.|hooksPath"
