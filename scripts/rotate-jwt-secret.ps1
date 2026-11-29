# AirSafe Schools - Cryptographic JWT Secret Rotation & SSM Provisioning (PowerShell)
# Hard Gate 1 & Finding S9: Enforces high-entropy 256-bit secret stored in SSM SecureString with version tracking.
param(
    [string]$EnvironmentName = "dev",
    [string]$Region = "ap-southeast-2"
)

$ErrorActionPreference = "Stop"

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$versionId = "v-$timestamp"

Write-Host "=== AirSafe Schools: Generating New Cryptographic JWT Secret ($versionId) ===" -ForegroundColor Cyan
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$parameterNames = @(
    "/airsafe/$EnvironmentName/jwt-secret",
    "/airsafe/$EnvironmentName/mcp-jwt-secret"
)

foreach ($parameterName in $parameterNames) {
    $bytes = New-Object byte[] 32
    $rng.GetBytes($bytes)
    $newSecret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""

    Write-Host "Setting SSM SecureString Parameter: $parameterName (Version: $versionId) in $Region..." -ForegroundColor Yellow
    $putResult = aws ssm put-parameter `
        --name "$parameterName" `
        --type "SecureString" `
        --value "$newSecret" `
        --description "AirSafe HMAC-SHA256 Scoped Secret for $EnvironmentName - $versionId" `
        --overwrite `
        --region "$Region" | ConvertFrom-Json

    aws ssm add-tags-to-resource `
        --resource-type "Parameter" `
        --resource-id "$parameterName" `
        --tags "Key=Version,Value=$versionId" "Key=RotatedAt,Value=$timestamp" `
        --region "$Region"

    Write-Host " Rotated SSM: $parameterName (SSM Version: $($putResult.Version), Tag: $versionId)" -ForegroundColor Green
}

foreach ($fnName in @("airsafe-api-$EnvironmentName", "airsafe-mcp-$EnvironmentName", "airsafe-chat-stream-$EnvironmentName")) {
    try {
        $varsJson = aws lambda get-function-configuration --function-name "$fnName" --region "$Region" --query "Environment.Variables" --output json
        $vars = $varsJson | ConvertFrom-Json
        if ($vars.PSObject.Properties.Name -contains "MCP_JWT_SECRET") {
            $vars.PSObject.Properties.Remove("MCP_JWT_SECRET")
        }
        $vars | Add-Member -MemberType NoteProperty -Name "SECRET_ROTATED_AT" -Value $timestamp -Force
        $envPayload = @{ Variables = $vars } | ConvertTo-Json -Compress -Depth 5
        $tmpEnvFile = Join-Path $env:TEMP "airsafe-lambda-env-$fnName-$timestamp.json"
        [System.IO.File]::WriteAllText($tmpEnvFile, $envPayload, (New-Object System.Text.UTF8Encoding($false)))
        try {
            aws lambda update-function-configuration --function-name "$fnName" --environment "file://$tmpEnvFile" --region "$Region" | Out-Null
            if ($LASTEXITCODE -ne 0) {
                throw "aws lambda update-function-configuration failed with exit code $LASTEXITCODE"
            }
            Write-Host " Recycled warm Lambda cache: $fnName" -ForegroundColor Green
        } finally {
            Remove-Item $tmpEnvFile -Force -ErrorAction SilentlyContinue
        }
    } catch {
        Write-Warning "Skipped Lambda recycle for $fnName : $_"
    }
}

Write-Host "Config version tracking enabled. Previous secret versions remain intact in SSM parameter history." -ForegroundColor Magenta
