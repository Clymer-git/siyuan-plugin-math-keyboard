param(
    [Parameter(Mandatory=$true)][string]$Src,
    [Parameter(Mandatory=$true)][string]$Dst
)
$ErrorActionPreference = "Stop"
if (Test-Path $Dst) { throw "target exists: $Dst" }
New-Item -ItemType Directory -Path $Dst -Force | Out-Null

foreach ($sub in @("src", "scripts", "public", "dist")) {
    $from = Join-Path $Src $sub
    if (Test-Path $from) {
        Copy-Item $from (Join-Path $Dst $sub) -Recurse -Force
    }
}
foreach ($f in @("package.zip", "plugin.json", "package.json", "tsconfig.json", "README.md", "README_zh_CN.md", "icon.png")) {
    $from = Join-Path $Src $f
    if (Test-Path $from) {
        Copy-Item $from (Join-Path $Dst $f) -Force
    }
}

$lines = New-Object System.Collections.Generic.List[string]
$groups = @("src", "scripts", "public", "dist")
foreach ($g in $groups) {
    $root = Join-Path $Dst $g
    if (-not (Test-Path $root)) { continue }
    if ($g -eq "dist") {
        Get-ChildItem $root -File | Sort-Object Name | ForEach-Object {
            $h = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
            $lines.Add("$h  $g\$($_.Name)")
        }
    } else {
        Get-ChildItem $root -Recurse -File | Sort-Object FullName | ForEach-Object {
            $rel = $_.FullName.Substring($Dst.Length + 1)
            $h = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
            $lines.Add("$h  $rel")
        }
    }
}
foreach ($f in @("package.zip", "plugin.json", "package.json", "tsconfig.json", "README.md", "README_zh_CN.md", "icon.png")) {
    $p = Join-Path $Dst $f
    if (Test-Path $p) {
        $h = (Get-FileHash $p -Algorithm SHA256).Hash.ToLower()
        $lines.Add("$h  $f")
    }
}
[System.IO.File]::WriteAllText((Join-Path $Dst "SHA256SUMS.txt"), ($lines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Output ("files hashed: " + $lines.Count)
