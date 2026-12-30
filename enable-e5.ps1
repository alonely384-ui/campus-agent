# Dot-source to opt in for this PowerShell session only.
param([string]$Root = (Join-Path $PSScriptRoot '../../../hj-dense'))
$assets = Join-Path $Root 'multilingual-e5-small'
foreach ($name in 'model_quantized.onnx','tokenizer.json') {
    if (-not (Test-Path -LiteralPath (Join-Path $assets $name) -PathType Leaf)) {
        throw "Missing E5 asset $name in $assets"
    }
}
$env:HJ_EMBED_DIR = (Resolve-Path -LiteralPath $assets).Path
$packages = Join-Path $Root 'packages'
if (Test-Path -LiteralPath $packages -PathType Container) {
    $packages = (Resolve-Path -LiteralPath $packages).Path
    if (-not $env:PYTHONPATH) { $env:PYTHONPATH = $packages }
    elseif ($packages -notin ($env:PYTHONPATH -split ';')) { $env:PYTHONPATH = "$packages;$env:PYTHONPATH" }
}
