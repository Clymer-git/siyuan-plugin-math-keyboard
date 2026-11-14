param(
    [Parameter(Mandatory = $true)][string]$File,
    [string]$Out = ""
)
$enc = New-Object System.Text.UTF8Encoding($false)
$src = [System.IO.File]::ReadAllText($File, $enc)
$n = $src.Length
$i = 0
$str = [char]0
$inLine = $false
$inBlock = $false
$esc = $false
$code = New-Object System.Text.StringBuilder
while ($i -lt $n) {
    $c = $src[$i]
    $c2 = if ($i + 1 -lt $n) { $src[$i + 1] } else { [char]0 }
    if ($inLine) { if ($c -eq "`n") { $inLine = $false }; $i++; continue }
    if ($inBlock) {
        if ($c -eq '*' -and $c2 -eq '/') { $inBlock = $false; $i += 2; continue }
        $i++; continue
    }
    if ($str -ne [char]0) {
        if ($esc) { $esc = $false; $i++; continue }
        if ($c -eq '\') { $esc = $true; $i++; continue }
        if ($c -eq $str) { $str = [char]0 }
        $i++; continue
    }
    if ($c -eq '/' -and $c2 -eq '/') { $inLine = $true; $i += 2; continue }
    if ($c -eq '/' -and $c2 -eq '*') { $inBlock = $true; $i += 2; continue }
    if ($c -eq '"' -or $c -eq "'" -or $c -eq '`') { $str = $c; $i++; continue }
    [void]$code.Append($c)
    $i++
}
$codeStr = $code.ToString()
$lines = @()
foreach ($pair in @(@('(', ')'), @('{', '}'), @('[', ']'))) {
    $a = ([regex]::Matches($codeStr, [regex]::Escape($pair[0]))).Count
    $b = ([regex]::Matches($codeStr, [regex]::Escape($pair[1]))).Count
    $ok = if ($a -eq $b) { 'OK' } else { 'MISMATCH' }
    $lines += ("{0}{1} = {2}/{3} {4}" -f $pair[0], $pair[1], $a, $b, $ok)
}
$bad = @()
foreach ($m in [regex]::Matches($codeStr, '[\uFF01-\uFF5E\u3000-\u303F\u201C\u201D\u2018\u2019]')) {
    $bad += ("U+{0:X4} {1}" -f [int][char]$m.Value, $m.Value)
}
$lines += ("fullwidth-in-code = " + $bad.Count)
$bad | Select-Object -First 12 | ForEach-Object { $lines += ("  " + $_) }
$lines += ("bytes = " + (Get-Item $File).Length)
$lines += ("lines = " + (([regex]::Matches($src, "`n")).Count + 1))
$text = $lines -join "`r`n"
if ($Out) { [System.IO.File]::WriteAllText($Out, $text, $enc) }
Write-Output $text
