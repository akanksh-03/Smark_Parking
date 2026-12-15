param(
    [string]$OutputZip = "smart_parking_se_release.zip"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$outputPath = if ([System.IO.Path]::IsPathRooted($OutputZip)) { $OutputZip } else { Join-Path $projectRoot $OutputZip }

if (Test-Path $outputPath) {
    Remove-Item $outputPath -Force
}

$stagingDir = Join-Path $env:TEMP ("smart_parking_release_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $stagingDir | Out-Null

function Test-ExcludedEntry {
    param(
        [string]$Name,
        [bool]$IsDirectory
    )

    if ($IsDirectory -and @(".git", "node_modules", "backups") -contains $Name) {
        return $true
    }

    if ($Name -eq ".env" -or ($Name -like ".env.*" -and $Name -ne ".env.example")) {
        return $true
    }

    if (
        $Name -like "*backup*.sql" -or
        $Name -like "*.bak.sql" -or
        $Name -like "*.dump*" -or
        $Name -like "*.sql.gz" -or
        $Name -like "*.sql.zip" -or
        $Name -like "*.zip" -or
        $Name -like "*.tar.gz"
    ) {
        return $true
    }

    return $false
}

try {
    $items = Get-ChildItem -Path $projectRoot -Force | Where-Object {
        -not (Test-ExcludedEntry -Name $_.Name -IsDirectory $_.PSIsContainer)
    }

    foreach ($item in $items) {
        Copy-Item -Path $item.FullName -Destination (Join-Path $stagingDir $item.Name) -Recurse -Force
    }

    # Scrub any nested excluded directories or files
    Get-ChildItem -Path $stagingDir -Recurse -Force -ErrorAction SilentlyContinue | Where-Object {
        Test-ExcludedEntry -Name $_.Name -IsDirectory $_.PSIsContainer
    } | Sort-Object { $_.FullName.Length } -Descending | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue

    [System.IO.Compression.ZipFile]::CreateFromDirectory($stagingDir, $outputPath)

    # Post-archive verification: confirm zero secrets, .git metadata, node_modules, backups, or prior ZIPs
    $zip = [System.IO.Compression.ZipFile]::OpenRead($outputPath)
    try {
        $entries = @($zip.Entries | ForEach-Object { $_.FullName })
        $forbidden = @(
            $entries | Where-Object {
                $normalized = $_ -replace "\\", "/"
                $normalized -match '(^|/)\.git(/|$)' -or
                $normalized -match '(^|/)node_modules(/|$)' -or
                $normalized -match '(^|/)backups(/|$)' -or
                ($normalized -match '(^|/)\.env($|\.)' -and $normalized -notmatch '\.env\.example$') -or
                $normalized -match 'backup.*\.sql$' -or
                $normalized -match '\.(bak\.sql|dump(\.sql)?|sql\.gz|sql\.zip|zip|tar\.gz)$'
            }
        )
        $hasEnvExample = ($entries | Where-Object { ($_ -replace "\\", "/") -eq ".env.example" }).Count -gt 0
        $hasMigrations = ($entries | Where-Object { ($_ -replace "\\", "/") -like "database/migrations/*.sql" }).Count -ge 3

        if ($forbidden.Count -gt 0) {
            throw "Release archive verification failed; excluded files detected: $($forbidden -join ', ')"
        }
        if (-not $hasEnvExample) {
            throw "Release archive verification failed; .env.example is missing."
        }
        if (-not $hasMigrations) {
            throw "Release archive verification failed; database/migrations/*.sql files are missing."
        }

        Write-Output "Created & verified clean distribution archive: $outputPath ($($entries.Count) entries; .env.example present; 0 secrets/.git/node_modules/backups/ZIPs)"
    } finally {
        $zip.Dispose()
    }
} catch {
    if (Test-Path $outputPath) {
        Remove-Item $outputPath -Force -ErrorAction SilentlyContinue
    }
    throw
} finally {
    if (Test-Path $stagingDir) {
        Remove-Item $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
