foreach ($port in 7777,8080,8888) {
  $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  foreach ($c in $conns) {
    try {
      Stop-Process -Id $c.OwningProcess -Force -ErrorAction Stop
      Write-Host ("Killed PID " + $c.OwningProcess + " on port " + $port)
    } catch {
      Write-Host ("Skip PID " + $c.OwningProcess + ": " + $_.Exception.Message)
    }
  }
}
