# Two separate Chromes for tools/compare.mjs: one forced onto the integrated GPU (port 9334), one on the discrete GPU
# (port 9335). Both like a 1080p laptop at 125 %, muted, kept rendering when hidden, profiles under desk_test\tmp.
param([string]$which = 'both')
$exe = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$common = @('--use-angle=d3d11','--no-first-run','--mute-audio','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling','--force-device-scale-factor=1.25','--window-size=1536,864','about:blank')
if ($which -in 'both','igpu') { Start-Process $exe -ArgumentList (@('--user-data-dir=$PSScriptRoot\..\..\tmp\chrome_igpu','--remote-debugging-port=9334','--force_low_power_gpu') + $common) }
if ($which -in 'both','dgpu') { Start-Process $exe -ArgumentList (@('--user-data-dir=$PSScriptRoot\..\..\tmp\chrome_dgpu','--remote-debugging-port=9335','--force_high_performance_gpu') + $common) }
