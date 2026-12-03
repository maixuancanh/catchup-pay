# Install pinned upstream dependencies into the ignored lib directory.
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$deps = @(
    @('reactive-lib-omni','https://github.com/Reactive-Network/reactive-lib-omni.git','v0.1.0','3ade0dcf1d27e67e5783ef807e73a1b9e0c0cce8'),
    @('openzeppelin-contracts','https://github.com/OpenZeppelin/openzeppelin-contracts.git','v5.4.0','c64a1edb67b6e3f4a15cca8909c9482ad33a02b0'),
    @('forge-std','https://github.com/foundry-rs/forge-std.git','v1.12.0','7117c90c8cf6c68e5acce4f09a6b24715cea4de6')
)
foreach ($dep in $deps) {
    $name,$url,$tag,$sha = $dep
    $path = Join-Path lib $name
    if (!(Test-Path -LiteralPath $path)) {
        git clone --depth 1 --branch $tag $url $path
        if ($LASTEXITCODE -ne 0) { throw "Clone failed for $name" }
    }
    $actual = git -C $path rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $actual -ne $sha) { throw "Unexpected revision for $name" }
}
