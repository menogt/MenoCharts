param(
    [string]$InnoCompiler,
    [string]$NodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source,
    [string]$NodeLicense
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$version = (Get-Content (Join-Path $project 'package.json') -Raw | ConvertFrom-Json).version
$nodeVersion, $nodeArch = ((& $NodeExecutable -p '[process.version, process.arch].join(" ")') -split ' ')
if ($LASTEXITCODE -ne 0 -or $nodeArch -ne 'x64') { throw 'An x64 Node.js executable is required.' }

if (-not $InnoCompiler) {
    $InnoCompiler = @(
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe')
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
        (Join-Path $env:ProgramFiles 'Inno Setup 7\ISCC.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $InnoCompiler) { throw 'Pass -InnoCompiler with the path to ISCC.exe.' }
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output = Join-Path $project 'dist'
$stage = Join-Path $output ('installer-build-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
$app = Join-Path $payload 'app'
$custom = Join-Path $app 'custom'
New-Item -ItemType Directory -Path $custom -Force | Out-Null

try {
    foreach ($name in @('public','lib','server.js','package.json','LICENSE','NOTICE')) {
        Copy-Item -LiteralPath (Join-Path $project $name) -Destination $app -Recurse
    }
    Copy-Item -LiteralPath (Join-Path $project 'custom\ema-ribbon-squeeze.js') -Destination $custom
    Copy-Item -LiteralPath $NodeExecutable -Destination (Join-Path $payload 'node.exe')
    $licenseTarget = Join-Path $payload 'NODE-LICENSE.txt'
    if ($NodeLicense) {
        Copy-Item -LiteralPath $NodeLicense -Destination $licenseTarget
    } else {
        Invoke-WebRequest -Uri "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile $licenseTarget
    }

    $launcher = Join-Path $payload 'Meno Charts.exe'
    $icon = Join-Path $PSScriptRoot 'meno.ico'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$launcher" "/win32icon:$icon" '/reference:System.Drawing.dll' '/reference:System.Windows.Forms.dll' (Join-Path $PSScriptRoot 'MenoCharts.cs')
    if ($LASTEXITCODE -ne 0) { throw 'The Meno Charts launcher could not be compiled.' }

    Copy-Item -LiteralPath $icon -Destination $stage
    $script = Join-Path $stage 'MenoCharts.iss'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'MenoCharts.iss') -Destination $script
    & $InnoCompiler "/DAppVersion=$version" "/O$output" $script
    if ($LASTEXITCODE -ne 0) { throw 'The Windows installer could not be compiled.' }
    Get-Item -LiteralPath (Join-Path $output "MenoCharts-Setup-$version-x64.exe")
} finally {
    $stagePath = [IO.Path]::GetFullPath($stage)
    if ((Split-Path -Parent $stagePath) -eq $output -and (Split-Path -Leaf $stagePath) -match '^installer-build-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $stagePath -Recurse -Force
    }
}
