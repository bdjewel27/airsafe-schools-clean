<#
.SYNOPSIS
  P1-07 Remediation Script for Legacy Public GitHub Repository (bdjewel27/airsafe-schools).
.DESCRIPTION
  Executes owner-authenticated GitHub cleanup using `gh` CLI:
   1. Sets legacy repository `bdjewel27/airsafe-schools` to Private (or deletes it with -DeleteOldRepo).
   2. Deletes all remote Releases, Tags (v1.0.0), and stale `dependabot/*` branches from `bdjewel27/airsafe-schools`.
   3. Prints GitHub Support data/cache removal instructions to purge `refs/pull/1..95` and cached commits/media.
  NOTE: Changing GitHub visibility, deleting releases, and submitting GitHub Support tickets require
  the repository owner to be authenticated via `gh auth login` or GitHub Web UI.
#>
param(
    [string]$Owner = "bdjewel27",
    [string]$OldRepo = "airsafe-schools",
    [switch]$DeleteOldRepo
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    throw "GitHub CLI (gh) is required. Install GitHub CLI and run 'gh auth login' as '$Owner'."
}

gh auth status | Out-Null
$fullRepo = "$Owner/$OldRepo"

if ($DeleteOldRepo) {
    Write-Host "Deleting legacy repository $fullRepo permanently..." -ForegroundColor Yellow
    gh repo delete "$fullRepo" --yes
    Write-Host "✅ Deleted $fullRepo. Also submit GitHub Support cache-purge request if forks/caches exist." -ForegroundColor Green
} else {
    Write-Host "1. Making $fullRepo PRIVATE..." -ForegroundColor Cyan
    gh api --method PATCH "repos/$fullRepo" -f private=true | Out-Null

    Write-Host "2. Deleting GitHub Releases on $fullRepo..." -ForegroundColor Cyan
    $releases = gh api "repos/$fullRepo/releases?per_page=100" | ConvertFrom-Json
    foreach ($rel in $releases) {
        gh api --method DELETE "repos/$fullRepo/releases/$($rel.id)" | Out-Null
        Write-Host "   Deleted release id=$($rel.id) ($($rel.tag_name))"
    }

    Write-Host "3. Deleting Git Tags on $fullRepo..." -ForegroundColor Cyan
    $tags = gh api "repos/$fullRepo/git/refs/tags?per_page=100" | ConvertFrom-Json
    foreach ($t in $tags) {
        $refPath = $t.ref -replace "^refs/", ""
        gh api --method DELETE "repos/$fullRepo/git/refs/$refPath" | Out-Null
        Write-Host "   Deleted tag ref: $($t.ref)"
    }

    Write-Host "4. Deleting non-default branches (dependabot/*, etc.) on $fullRepo..." -ForegroundColor Cyan
    $repoInfo = gh api "repos/$fullRepo" | ConvertFrom-Json
    $defaultBranch = $repoInfo.default_branch
    $branches = gh api "repos/$fullRepo/branches?per_page=100" | ConvertFrom-Json
    foreach ($b in $branches) {
        if ($b.name -ne $defaultBranch) {
            gh api --method DELETE "repos/$fullRepo/git/refs/heads/$($b.name)" | Out-Null
            Write-Host "   Deleted branch: $($b.name)"
        }
    }
}

Write-Host ""
Write-Host "=== REQUIRED GITHUB SUPPORT STEP (PR References refs/pull/* & Cached Objects) ===" -ForegroundColor Magenta
Write-Host "Open: https://support.github.com/contact?tags=rr-remove-data" -ForegroundColor Yellow
Write-Host "Request permanent removal of all cached commits, refs/pull/1..95, exposed credentials, WhatsApp screenshots, and personal social references from $fullRepo."
