# Keeps the PC from sleeping while a log file lacks its "done" marker.
# Uses SetThreadExecutionState (what media players use); no settings change,
# and the request ends when this script exits.
param([string]$Log, [string]$Done)
Add-Type -Namespace Win -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$ES_CONTINUOUS = [uint32]"0x80000000"; $ES_SYSTEM_REQUIRED = [uint32]"0x00000001"
[void][Win.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED)
try {
  for ($i = 0; $i -lt 2880; $i++) {
    if ((Test-Path $Log) -and (Select-String -Path $Log -Pattern $Done -SimpleMatch -Quiet)) { break }
    Start-Sleep -Seconds 30
  }
} finally {
  [void][Win.Power]::SetThreadExecutionState($ES_CONTINUOUS)
}
