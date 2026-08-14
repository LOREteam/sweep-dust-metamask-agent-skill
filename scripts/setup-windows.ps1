Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$EnvExamplePath = Join-Path $ProjectRoot ".env.example"
$EnvPath = Join-Path $ProjectRoot ".env"
$StateDir = Join-Path $ProjectRoot ".sweep-dust"
$AgentHomeDir = Join-Path $ProjectRoot ".mm-home"

function Protect-LocalPath {
  param(
    [Parameter(Mandatory = $true)]
    [string]$LiteralPath,
    [switch]$Directory
  )

  $CurrentUserSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  if ($null -eq $CurrentUserSid) {
    throw "Unable to determine the current Windows user for local ACL hardening."
  }

  $AllowedSidValues = @(
    $CurrentUserSid.Value,
    "S-1-5-18",
    "S-1-5-32-544"
  )
  $InheritanceFlags = if ($Directory) {
    [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor
      [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  } else {
    [System.Security.AccessControl.InheritanceFlags]::None
  }

  $Acl = if ($Directory) {
    [System.IO.Directory]::GetAccessControl($LiteralPath)
  } else {
    [System.IO.File]::GetAccessControl($LiteralPath)
  }
  $Acl.SetAccessRuleProtection($true, $false)
  foreach ($Rule in @($Acl.Access)) {
    [void]$Acl.RemoveAccessRuleSpecific($Rule)
  }
  foreach ($SidValue in $AllowedSidValues) {
    $Rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
      [System.Security.Principal.SecurityIdentifier]::new($SidValue),
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      $InheritanceFlags,
      [System.Security.AccessControl.PropagationFlags]::None,
      [System.Security.AccessControl.AccessControlType]::Allow
    )
    [void]$Acl.AddAccessRule($Rule)
  }
  if ($Directory) {
    [System.IO.Directory]::SetAccessControl($LiteralPath, $Acl)
  } else {
    [System.IO.File]::SetAccessControl($LiteralPath, $Acl)
  }

  $VerifiedAcl = if ($Directory) {
    [System.IO.Directory]::GetAccessControl($LiteralPath)
  } else {
    [System.IO.File]::GetAccessControl($LiteralPath)
  }
  $UnexpectedAllowRules = @($VerifiedAcl.Access | Where-Object {
    if ($_.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) {
      return $false
    }
    $RuleSid = $_.IdentityReference.Translate(
      [System.Security.Principal.SecurityIdentifier]
    ).Value
    return $AllowedSidValues -notcontains $RuleSid
  })
  if (-not $VerifiedAcl.AreAccessRulesProtected -or $UnexpectedAllowRules.Count -gt 0) {
    throw "Local ACL hardening could not be verified."
  }
}

if (-not (Test-Path -LiteralPath $EnvExamplePath -PathType Leaf)) {
  throw ".env.example was not found. Run this script from the released project directory."
}

if (-not (Test-Path -LiteralPath $EnvPath -PathType Leaf)) {
  Copy-Item -LiteralPath $EnvExamplePath -Destination $EnvPath
  $PreviewIntentSecretBytes = [byte[]]::new(32)
  $RandomNumberGenerator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $RandomNumberGenerator.GetBytes($PreviewIntentSecretBytes)
  } finally {
    $RandomNumberGenerator.Dispose()
  }
  $PreviewIntentSecret = -join ($PreviewIntentSecretBytes | ForEach-Object { $_.ToString("x2") })
  $EnvContent = Get-Content -LiteralPath $EnvPath -Raw
  $EnvContent = $EnvContent -replace '(?m)^SWEEP_DUST_PREVIEW_INTENT_SECRET=.*$', "SWEEP_DUST_PREVIEW_INTENT_SECRET=$PreviewIntentSecret"
  [System.IO.File]::WriteAllText($EnvPath, $EnvContent, [System.Text.UTF8Encoding]::new($false))
  Write-Host "Created .env from .env.example"
  Write-Host "Generated SWEEP_DUST_PREVIEW_INTENT_SECRET in .env"
} else {
  Write-Host ".env already exists; leaving it unchanged"
}
Protect-LocalPath -LiteralPath $EnvPath

if (-not (Test-Path -LiteralPath $StateDir -PathType Container)) {
  New-Item -ItemType Directory -Path $StateDir | Out-Null
  Write-Host "Created .sweep-dust"
} else {
  Write-Host ".sweep-dust already exists"
}
Protect-LocalPath -LiteralPath $StateDir -Directory

if (-not (Test-Path -LiteralPath $AgentHomeDir -PathType Container)) {
  New-Item -ItemType Directory -Path $AgentHomeDir | Out-Null
  Write-Host "Created .mm-home"
} else {
  Write-Host ".mm-home already exists"
}
Protect-LocalPath -LiteralPath $AgentHomeDir -Directory
Write-Host "Hardened local Windows ACLs"

Write-Host ""
Write-Host "Next steps:"
Write-Host "1. If mm is not installed on PATH, set MM_CLI_PATH to its absolute path in .env."
Write-Host "2. Set MM_HOME to .mm-home or your dedicated Agent Wallet profile directory."
Write-Host "3. Authenticate Agent Wallet manually. Run npm run doctor; it verifies the reviewed Agent Wallet CLI version."
Write-Host "4. Before live execution, run: npm run e2e:local, npm run release:check, npm run preflight"
Write-Host ""
Write-Host "This setup script does not log in, request quotes, execute swaps, or print secrets."
