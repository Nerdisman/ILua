Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 1024, 1024
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias

# 圆角矩形路径
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$radius = 200
$d = $radius * 2
$rect = New-Object System.Drawing.Rectangle 0, 0, 1024, 1024
$path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
$path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
$path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
$path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
$path.CloseFigure()

# 深靛渐变背景
$c1 = [System.Drawing.Color]::FromArgb(255, 16, 16, 28)
$c2 = [System.Drawing.Color]::FromArgb(255, 44, 38, 78)
$grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $c1, $c2, 48)
$g.FillPath($grad, $path)

# 顶部月光辉
$glowC = [System.Drawing.Color]::FromArgb(40, 122, 165, 245)
$glowBrush = New-Object System.Drawing.SolidBrush $glowC
$g.FillEllipse($glowBrush, 180, 90, 700, 460)

# 金色月牙：大金圆 + 偏移裁切圆
$gold = [System.Drawing.Color]::FromArgb(255, 232, 195, 122)
$moonBrush = New-Object System.Drawing.SolidBrush $gold
$g.FillEllipse($moonBrush, 300, 260, 460, 460)
$cutC = [System.Drawing.Color]::FromArgb(255, 34, 30, 62)
$cutBrush = New-Object System.Drawing.SolidBrush $cutC
$g.FillEllipse($cutBrush, 375, 345, 430, 430)

# 月牙微光描边
$moonEdge = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(90, 255, 230, 180)), 6
$g.DrawEllipse($moonEdge, 300, 260, 460, 460)

# 蓝色星光 + 十字光芒
$blue = [System.Drawing.Color]::FromArgb(255, 122, 165, 245)
$starBrush = New-Object System.Drawing.SolidBrush $blue
$g.FillEllipse($starBrush, 668, 262, 96, 96)
$rayPen = New-Object System.Drawing.Pen $blue, 26
$rayPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$rayPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawLine($rayPen, 716, 130, 716, 218)
$g.DrawLine($rayPen, 716, 400, 716, 488)
$g.DrawLine($rayPen, 584, 310, 668, 310)
$g.DrawLine($rayPen, 760, 310, 844, 310)
# 小星点
$dotBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 224, 231, 255))
$g.FillEllipse($dotBrush, 500, 150, 26, 26)

$bmp.Save("src-tauri\icons\app-icon.png", [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Host "icon generated"
Get-Item "src-tauri\icons\app-icon.png" | Select-Object Name, Length
