# Fix backslash directory separators inside a zip produced by Compress-Archive (PS 5.1 bug).
# Only the name bytes in local headers / central directory are touched; data and CRCs stay intact.
# ASCII only; no custom functions (kept inline for reliability).
param([string]$Zip)

$ErrorActionPreference = "Stop"

$b = [System.IO.File]::ReadAllBytes($Zip)
$len = $b.Length

# locate EOCD (PK\x05\x06) scanning backwards
$eocd = -1
$start = $len - 22
if ($start -lt 0) { throw "file too small" }
for ($i = $start; $i -ge 0; $i--) {
    if ($b[$i] -eq 0x50 -and $b[$i + 1] -eq 0x4B -and $b[$i + 2] -eq 0x05 -and $b[$i + 3] -eq 0x06) {
        $eocd = $i
        break
    }
}
if ($eocd -lt 0) { throw "EOCD not found" }

$count = [int]$b[$eocd + 10] -bor ([int]$b[$eocd + 11] -shl 8)
$cd = [int]$b[$eocd + 16] -bor ([int]$b[$eocd + 17] -shl 8) -bor ([int]$b[$eocd + 18] -shl 16) -bor ([int]$b[$eocd + 19] -shl 24)

$fixed = 0
$names = New-Object System.Collections.ArrayList
$p = $cd
for ($n = 0; $n -lt $count; $n++) {
    if (-not ($b[$p] -eq 0x50 -and $b[$p + 1] -eq 0x4B -and $b[$p + 2] -eq 0x01 -and $b[$p + 3] -eq 0x02)) {
        throw ("bad central directory signature at " + $p)
    }
    $nameLen = [int]$b[$p + 28] -bor ([int]$b[$p + 29] -shl 8)
    $extraLen = [int]$b[$p + 30] -bor ([int]$b[$p + 31] -shl 8)
    $commentLen = [int]$b[$p + 32] -bor ([int]$b[$p + 33] -shl 8)
    $localOff = [int]$b[$p + 42] -bor ([int]$b[$p + 43] -shl 8) -bor ([int]$b[$p + 44] -shl 16) -bor ([int]$b[$p + 45] -shl 24)

    $nameOff = $p + 46
    for ($k = 0; $k -lt $nameLen; $k++) {
        if ($b[$nameOff + $k] -eq 0x5C) {
            $b[$nameOff + $k] = 0x2F
            $fixed++
        }
    }
    $nm = [System.Text.Encoding]::UTF8.GetString($b, $nameOff, $nameLen)
    [void]$names.Add($nm)

    $lNameLen = [int]$b[$localOff + 26] -bor ([int]$b[$localOff + 27] -shl 8)
    if ($lNameLen -ne $nameLen) { throw ("name length mismatch for " + $nm) }
    $lNameOff = $localOff + 30
    for ($k = 0; $k -lt $lNameLen; $k++) {
        if ($b[$lNameOff + $k] -eq 0x5C) {
            $b[$lNameOff + $k] = 0x2F
            $fixed++
        }
    }

    $p = $p + 46 + $nameLen + $extraLen + $commentLen
}

[System.IO.File]::WriteAllBytes($Zip, $b)

$nested = 0
$back = 0
foreach ($nm in $names) {
    if ($nm.Contains("/")) { $nested++ }
    if ($nm.Contains("\")) { $back++ }
}
Write-Output ("entries=" + $count + " replaced=" + $fixed + " nested=" + $nested + " stillBackslash=" + $back)
Write-Output ("names: " + ($names -join ", "))
