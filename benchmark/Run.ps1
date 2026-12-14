[CmdletBinding()]
param([Parameter(Mandatory, Position=0)][string]$InputPath,
      [Parameter(Position=1)][string]$OutputPath)
$ErrorActionPreference='Stop'
$inputFile=(Resolve-Path -LiteralPath $InputPath).Path
if(!$OutputPath){$OutputPath=Join-Path (Get-Location) ('YuE2-measure-'+(Get-Date -Format 'yyyyMMdd-HHmmss-fff'))}
$local=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\superpowers\yue2-studio\round-2026-12-14'))
$oldOaa=$env:OAA_HOME
$oldLens=$env:MIXLENS_EXE
try {
 if(!$oldOaa -and !(Test-Path -LiteralPath "$PSScriptRoot\bin\oaa\bin\oaa.exe") -and (Test-Path -LiteralPath "$local\oaa\bin\oaa.exe")){$env:OAA_HOME="$local\oaa"}
 if(!$oldLens -and !(Test-Path -LiteralPath "$PSScriptRoot\bin\mixlens.exe") -and (Test-Path -LiteralPath "$local\mixlens-bin\mixlens.exe")){$env:MIXLENS_EXE="$local\mixlens-bin\mixlens.exe"}
 node "$PSScriptRoot\measure.cjs" $OutputPath $inputFile
 if($LASTEXITCODE){throw 'Review error output and report.json; input was not modified.'}
 Write-Output (Join-Path $OutputPath 'report.csv')
}finally{
 $env:OAA_HOME=$oldOaa
 $env:MIXLENS_EXE=$oldLens
}
