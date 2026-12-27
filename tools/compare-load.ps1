# What FreeSeries and SteelSeries GG (Sonar) cost on this PC, side by side: CPU, memory, processes. Only reads.
# Start GG with Sonar on, play something, close both windows to the tray, then: pwsh -File tools/compare-load.ps1
param([int]$Seconds = 30)
function Get-Apps {
    $all = Get-CimInstance Win32_Process
    foreach ($app in 'FreeSeries', 'SteelSeries GG') {
        $ids = [System.Collections.Generic.HashSet[int]]::new()
        $all | Where-Object { if ($app -eq 'FreeSeries') { $_.Name -eq 'freeseries-app.exe' } else { $_.ExecutablePath -like '*\SteelSeries\*' } } | ForEach-Object { [void]$ids.Add([int]$_.ProcessId) }
        # Their web views and helpers count too.
        do { $n = $ids.Count; $all | Where-Object { $ids.Contains([int]$_.ParentProcessId) } | ForEach-Object { [void]$ids.Add([int]$_.ProcessId) } } while ($ids.Count -ne $n)
        [pscustomobject]@{ App = $app; Processes = @(if ($ids.Count) { Get-Process -Id @($ids) -ErrorAction SilentlyContinue }) }
    }
}
$before = @{}; $start = Get-Date
(Get-Apps).Processes | ForEach-Object { $before[$_.Id] = $_.CPU }
Start-Sleep $Seconds
$after = Get-Apps; $took = ((Get-Date) - $start).TotalSeconds
$after | ForEach-Object {
    $p = $_.Processes
    if (-not $p) { return [pscustomobject]@{ App = $_.App; Processes = 'not running' } }
    $cpu = ($p | Where-Object { $before.ContainsKey($_.Id) } | ForEach-Object { $_.CPU - $before[$_.Id] } | Measure-Object -Sum).Sum
    [pscustomobject]@{ App = $_.App; Processes = $p.Count; 'CPU, % of one core' = [math]::Round(100 * $cpu / $took, 1); 'Private MB' = [math]::Round(($p | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB); 'Working set MB' = [math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum / 1MB) }
} | Format-Table App, Processes, 'CPU, % of one core', 'Private MB', 'Working set MB' -AutoSize
