$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'originals-decoder'
$packages = @(
    @{ Url = 'https://registry.npmjs.org/@audio/decode-aac/-/decode-aac-1.6.0.tgz'; Hash = '4EdPNlHkFstqlfZhMC1pER+SKKldh1ZubD2VaxLAxSPH8fLA6upwVCVyMnqZ41PD6XTBrvf87aRZ0aPQTb4eiw=='; Target = $root; Files = @() },
    @{ Url = 'https://registry.npmjs.org/mp4box/-/mp4box-2.6.0.tgz'; Hash = 'qsq+0GXcZfbrDpG6CrSsooha4R9+lMBnYGaaIjKgD/7dSddyERe9Q2FaGceXFvGfRLuAJkFrbI6MOZZInAVpGQ=='; Target = (Join-Path $root 'mp4box'); Files = @('package/dist/*.mjs', 'package/LICENSE') }
)
foreach ($package in $packages) {
    $archive = [IO.Path]::GetTempFileName()
    try {
        Invoke-WebRequest -UseBasicParsing $package.Url -OutFile $archive
        $sha = [Security.Cryptography.SHA512]::Create()
        try { $actual = [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($archive))) }
        finally { $sha.Dispose() }
        if ($actual -ne $package.Hash) { throw "Dependency checksum mismatch" }
        New-Item -ItemType Directory -Force -Path $package.Target | Out-Null
        $files = $package.Files
        tar.exe -xf $archive -C $package.Target --strip-components=1 @files
        if ($LASTEXITCODE) { throw "Dependency extraction failed" }
    }
    finally { [IO.File]::Delete($archive) }
}
Get-ChildItem (Join-Path $root 'mp4box/dist') -Filter '*.mjs' | ForEach-Object {
    $contents = [IO.File]::ReadAllText($_.FullName).Replace('.mjs"', '.js"')
    [IO.File]::WriteAllText([IO.Path]::ChangeExtension($_.FullName,'js'), $contents)
    [IO.File]::Delete($_.FullName)
}
