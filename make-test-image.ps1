Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 900, 240
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$font = New-Object System.Drawing.Font('Microsoft YaHei', 26)
$fontEn = New-Object System.Drawing.Font('Arial', 20)
$brush = [System.Drawing.Brushes]::Black
$g.DrawString('屏幕识别测试：你好，世界！', $font, $brush, 20, 30)
$g.DrawString('Question 3: What is time complexity?', $fontEn, $brush, 20, 100)
$g.DrawString('答案：O(n log n)  1234567890', $font, $brush, 20, 160)
$g.Dispose()
$out = Join-Path $PSScriptRoot 'ocr-test-image.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "saved: $out"
