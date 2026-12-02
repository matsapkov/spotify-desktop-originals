$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('spotify-originals-' + [guid]::NewGuid())
$source = 'https://raw.githubusercontent.com/matsapkov/spotify-desktop-originals/main'
$extension = 'spicetify-originals.js'

function Invoke-Spicetify {
    & $cli @args
    if ($LASTEXITCODE -ne 0) { throw "Spicetify failed: $args ($LASTEXITCODE)" }
}

function Find-Spicetify {
    $command = Get-Command spicetify.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $default = Join-Path $env:LOCALAPPDATA 'spicetify\spicetify.exe'
    if (Test-Path -LiteralPath $default) { return $default }
    $packages = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
    if (Test-Path -LiteralPath $packages) {
        Get-ChildItem -LiteralPath $packages -Directory -Filter 'Spicetify.Spicetify*' |
            Get-ChildItem -Recurse -File -Filter spicetify.exe |
            Select-Object -First 1 -ExpandProperty FullName
    }
}

try {
    $cli = Find-Spicetify
    if (!$cli) {
        if (!(Get-Command winget.exe -ErrorAction SilentlyContinue)) {
            throw 'Windows App Installer (winget) is required to install Spicetify automatically.'
        }
        winget install --id Spicetify.Spicetify --exact --source winget --scope user --accept-package-agreements --accept-source-agreements --disable-interactivity
        if ($LASTEXITCODE -ne 0) { throw "WinGet failed: $LASTEXITCODE" }
        $cli = Find-Spicetify
        if (!$cli) { throw 'Spicetify executable was not found after installation.' }
    }

    $config = Invoke-Spicetify -c
    $spotify = Invoke-Spicetify config spotify_path
    if (!$spotify -or !(Test-Path -LiteralPath (Join-Path $spotify 'Apps'))) {
        throw 'Install Spotify Desktop, open it and sign in, then run this command again.'
    }

    New-Item -ItemType Directory -Force -Path (Join-Path $root 'originals-decoder') | Out-Null
    foreach ($file in @($extension, 'install-decoder.ps1', 'originals-decoder/playback.js', 'originals-decoder/worker.js')) {
        Invoke-WebRequest -UseBasicParsing "$source/$file" -OutFile (Join-Path $root $file)
    }
    # Run in the same process, including when script files are disabled by its default policy.
    $decoderScript = Join-Path $root 'install-decoder.ps1'
    Unblock-File -LiteralPath $decoderScript
    & $decoderScript

    $extensions = Join-Path (Split-Path $config) 'Extensions'
    New-Item -ItemType Directory -Force -Path $extensions | Out-Null
    Copy-Item -LiteralPath (Join-Path $root $extension) -Destination $extensions -Force
    Invoke-Spicetify config extensions $extension

    $xpui = Join-Path $spotify 'Apps\xpui'
    if (Test-Path -LiteralPath (Join-Path $xpui 'index.html')) {
        Invoke-Spicetify -n apply
    } else {
        Invoke-Spicetify -n backup apply
    }
    $assets = Join-Path $xpui 'extensions'
    if (!(Test-Path -LiteralPath (Join-Path $assets $extension))) {
        throw 'Spicetify did not load the extension. Check its output above.'
    }
    Copy-Item -LiteralPath (Join-Path $root 'originals-decoder') -Destination $assets -Recurse -Force
    Invoke-Spicetify restart
    Write-Host 'Spotify Desktop Originals installed.'
} finally {
    if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root, $true) }
}
