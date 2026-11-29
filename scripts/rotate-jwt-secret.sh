#!/usr/bin/env bash
# AirSafe Schools - Cryptographic JWT Secret Rotation & SSM Provisioning
# Hard Gate 1 & Finding S9: Enforces high-entropy 256-bit secret stored in SSM SecureString with version tracking.
set -euo pipefail

ENV_NAME="${1:-dev}"
PARAMETER_NAME="/airsafe/${ENV_NAME}/jwt-secret"
AWS_REGION="${AWS_REGION:-ap-southeast-2}"
TIMESTAMP=$(date -u +"%Y%m%dT%H%M%SZ")
VERSION_ID="v-${TIMESTAMP}"

echo "=== AirSafe Schools: Generating New Cryptographic JWT Secret (${VERSION_ID}) ==="
for PARAMETER_NAME in "/airsafe/${ENV_NAME}/jwt-secret" "/airsafe/${ENV_NAME}/mcp-jwt-secret"; do
  NEW_SECRET=$(openssl rand -hex 32)
  echo "Setting SSM SecureString Parameter: $PARAMETER_NAME (Version: $VERSION_ID) in $AWS_REGION..."
  aws ssm put-parameter \
    --name "$PARAMETER_NAME" \
    --type "SecureString" \
    --value "$NEW_SECRET" \
    --description "AirSafe HMAC-SHA256 Scoped Secret for $ENV_NAME - $VERSION_ID" \
    --overwrite \
    --region "$AWS_REGION" >/dev/null

  aws ssm add-tags-to-resource \
    --resource-type "Parameter" \
    --resource-id "$PARAMETER_NAME" \
    --tags "Key=Version,Value=$VERSION_ID" "Key=RotatedAt,Value=$TIMESTAMP" \
    --region "$AWS_REGION"

  echo "✅ Rotated SSM secret: $PARAMETER_NAME ($VERSION_ID)"
done

for FN_NAME in "airsafe-api-${ENV_NAME}" "airsafe-mcp-${ENV_NAME}" "airsafe-chat-stream-${ENV_NAME}"; do
  if EXISTING_ENV=$(aws lambda get-function-configuration --function-name "$FN_NAME" --region "$AWS_REGION" --query "Environment.Variables" --output json 2>/dev/null); then
    UPDATED_ENV=$(node -e "const v=JSON.parse(process.argv[1]||'{}'); delete v.MCP_JWT_SECRET; v.SECRET_ROTATED_AT=process.argv[2]; console.log(JSON.stringify({Variables:v}));" "$EXISTING_ENV" "$TIMESTAMP")
    aws lambda update-function-configuration --function-name "$FN_NAME" --environment "$UPDATED_ENV" --region "$AWS_REGION" >/dev/null
    echo "✅ Recycled warm Lambda cache: $FN_NAME"
  fi
done

echo "Config version tracking enabled. Previous secret versions remain intact in SSM parameter history."
