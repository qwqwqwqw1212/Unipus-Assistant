param([switch]$InstallScript,[switch]$CheckOnly)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
try {
    $node=(Get-Command node.exe).Source
    if ([int](& $node -p 'parseInt(process.versions.node)') -lt 18) { throw 'Node.js 18+ required.' }
    foreach ($name in 'app/server.mjs','userscripts/unipus.user.js','models/base.en/model.bin','models/base.en/config.json','models/base.en/tokenizer.json','models/base.en/vocabulary.txt') {
        if (!(Test-Path $name -PathType Leaf)) { throw "Missing file: $name" }
    }
    $python=Join-Path $PSScriptRoot 'runtime/asr-venv/Scripts/python.exe'
    $valid=$false
    if (Test-Path $python) {
        $ErrorActionPreference='Continue'
        & $python -B -c 'import faster_whisper' 2>$null
        $valid=$LASTEXITCODE -eq 0
        $ErrorActionPreference='Stop'
    }
    if (!$valid) {
        if ($CheckOnly) { throw 'Python environment needs setup.' }
        $base=Get-Command py.exe -ErrorAction SilentlyContinue
        $flags=@('-3')
        if (!$base) { $base=Get-Command python.exe; $flags=@() }
        if (Test-Path 'runtime/asr-venv') { Rename-Item 'runtime/asr-venv' ('asr-venv.backup-'+[guid]::NewGuid().ToString('N')) }
        & $base.Source @flags -m venv runtime/asr-venv
        if ($LASTEXITCODE) { throw 'Python environment creation failed.' }
        & $python -m pip install 'faster-whisper==1.2.1'
        if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
    }
    if ($CheckOnly) { Write-Host 'Environment ready.'; exit 0 }
    $file=Join-Path $PSScriptRoot 'config.local.json'
    $cfg=if (Test-Path $file) { Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json } else { [pscustomobject]@{} }
    $changed=$false
    $mapping=@{apiUrl='UNIPUS_API_URL';model='UNIPUS_MODEL';apiKey='UNIPUS_API_KEY'}
    foreach ($key in 'apiUrl','model','apiKey') {
        if ([string]::IsNullOrWhiteSpace($cfg.$key) -and [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($mapping[$key]))) {
            $value=if ($key -eq 'apiKey') { [Net.NetworkCredential]::new('',(Read-Host 'API key' -AsSecureString)).Password } else { Read-Host $key }
            if ([string]::IsNullOrWhiteSpace($value)) { throw "$key is required." }
            $cfg | Add-Member -NotePropertyName $key -NotePropertyValue $value.Trim() -Force
            $changed=$true
        }
    }
    if ([string]::IsNullOrWhiteSpace($cfg.token)) {
        $token=& $node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
        if (!$token) { throw 'Token generation failed.' }
        $cfg | Add-Member -NotePropertyName token -NotePropertyValue $token -Force
        $changed=$true
    }
    if ($changed) { [IO.File]::WriteAllText($file,($cfg | ConvertTo-Json -Depth 20)) }
    $env:UNIPUS_PORT='17861'
    function Get-Health {
        try { Invoke-RestMethod 'http://127.0.0.1:17861/health' -Headers @{Authorization=('Bearer '+$cfg.token.Trim())} -TimeoutSec 1 }
        catch { $null }
    }
    $health=Get-Health
    if (!$health) {
        $service=Start-Process $node -ArgumentList 'app/server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
        for ($i=0; $i -lt 20 -and !$health -and !$service.HasExited; $i++) {
            Start-Sleep -Milliseconds 400
            $health=Get-Health
        }
    }
    if (!$health -or $health.api -ne 1) { throw 'Service unavailable on port 17861.' }
    if (!$health.ready) { throw ($health.issues -join ', ') }
    $marker=Join-Path $env:LOCALAPPDATA 'UnipusAssistant/browser-setup.done'
    if ($InstallScript -or !(Test-Path $marker)) {
        Start-Process explorer.exe -ArgumentList ('/select,"{0}"' -f (Join-Path $PSScriptRoot 'userscripts/unipus.user.js'))
        Start-Process 'microsoft-edge:https://www.tampermonkey.net/'
        Write-Host 'Open the Tampermonkey dashboard in Edge, drag in the selected script and confirm installation.'
        Write-Host ('Userscript connection token: '+$cfg.token.Trim())
        if ((Read-Host 'Installed? [y/N]') -eq 'y') {
            New-Item -ItemType Directory -Path (Split-Path $marker) -Force | Out-Null
            New-Item -ItemType File -Path $marker -Force | Out-Null
        }
    }
    Start-Process 'microsoft-edge:https://ucontent.unipus.cn/'
    Read-Host 'Press Enter to close the launcher'
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
