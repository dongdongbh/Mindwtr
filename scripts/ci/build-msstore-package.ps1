param(
  [Parameter(Mandatory)][string]$BinaryDirectory,
  [Parameter(Mandatory)][string]$IconDirectory,
  [Parameter(Mandatory)][string]$MsixVersion,
  [Parameter(Mandatory)][string]$OutputPath,
  [string]$IdentityName = 'DongdaLi.Mindwtr',
  [string]$Publisher = 'CN=76AC9B15-7A1B-49FF-9342-2BE80735A1E6',
  [string]$PublisherDisplayName = 'Dongda Li'
)
$ErrorActionPreference = 'Stop'
if ($MsixVersion -notmatch '^[1-9][0-9]*\.[0-9]+\.[0-9]+\.0$') { throw 'Invalid Store package version' }
$buildDir = $BinaryDirectory
$iconDir = $IconDirectory
$outDir = "msix-staging"
Remove-Item -Recurse -Force $outDir -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
New-Item -ItemType Directory -Force -Path "$outDir\Assets" | Out-Null
Copy-Item "$buildDir/mindwtr.exe" -Destination "$outDir\mindwtr.exe"
if (Test-Path "$buildDir/mindwtr-mcp.exe") {
  Copy-Item "$buildDir/mindwtr-mcp.exe" -Destination "$outDir\mindwtr-mcp.exe"
}
if (Test-Path "$buildDir/WebView2Loader.dll") {
  Copy-Item "$buildDir/WebView2Loader.dll" -Destination "$outDir"
}
Copy-Item "$iconDir/Square44x44Logo.png" "$outDir\Assets\StoreLogo.png"
Copy-Item "$iconDir/Square150x150Logo.png" "$outDir\Assets\Square150x150Logo.png"
Copy-Item "$iconDir/Square44x44Logo.png" "$outDir\Assets\Square44x44Logo.png"
$widgetsBoardAssets = Join-Path $iconDir 'widgets-board'
$hasWidgetsBoardProvider = Test-Path (Join-Path $widgetsBoardAssets 'FocusLight.png')
$widgetsBoardDependency = ''
$widgetsBoardExtensions = ''
if ($hasWidgetsBoardProvider) {
  New-Item -ItemType Directory -Force -Path "$outDir\Assets\WidgetsBoard" | Out-Null
  Copy-Item "$widgetsBoardAssets/FocusLight.png" "$outDir\Assets\WidgetsBoard\FocusLight.png"
  Copy-Item "$widgetsBoardAssets/FocusDark.png" "$outDir\Assets\WidgetsBoard\FocusDark.png"
  $widgetsBoardDependency = @"
    <PackageDependency Name="Microsoft.WindowsAppRuntime.2" MinVersion="2.0.1.0" Publisher="CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" />

"@
  $widgetsBoardExtensions = @"
        <com:Extension Category="windows.comServer">
          <com:ComServer>
            <com:ExeServer Executable="mindwtr.exe" Arguments="--widgets-board-provider" DisplayName="Mindwtr Widgets Board provider">
              <com:Class Id="9B2FB7C3-A790-4194-94BE-B90AC7D03C39" DisplayName="Mindwtr Widgets Board provider" />
            </com:ExeServer>
          </com:ComServer>
        </com:Extension>
        <uap3:Extension Category="windows.appExtension">
          <uap3:AppExtension Name="com.microsoft.windows.widgets" DisplayName="Mindwtr" Id="MindwtrWidgetsBoard" PublicFolder="Public">
            <uap3:Properties>
              <WidgetProvider>
                <ProviderIcons>
                  <Icon Path="Assets\Square44x44Logo.png" />
                </ProviderIcons>
                <Activation>
                  <CreateInstance ClassId="9B2FB7C3-A790-4194-94BE-B90AC7D03C39" />
                </Activation>
                <Definitions>
                  <Definition Id="FocusList" DisplayName="Today's Focus" Description="Your focus list and quick capture">
                    <Capabilities>
                      <Capability>
                        <Size Name="small" />
                      </Capability>
                      <Capability>
                        <Size Name="medium" />
                      </Capability>
                      <Capability>
                        <Size Name="large" />
                      </Capability>
                    </Capabilities>
                    <ThemeResources>
                      <Icons>
                        <Icon Path="Assets\Square44x44Logo.png" />
                      </Icons>
                      <Screenshots>
                        <Screenshot Path="Assets\WidgetsBoard\FocusLight.png" DisplayAltText="Mindwtr focus list widget" />
                      </Screenshots>
                      <DarkMode>
                        <Screenshots>
                          <Screenshot Path="Assets\WidgetsBoard\FocusDark.png" DisplayAltText="Mindwtr focus list widget" />
                        </Screenshots>
                      </DarkMode>
                      <LightMode>
                        <Screenshots>
                          <Screenshot Path="Assets\WidgetsBoard\FocusLight.png" DisplayAltText="Mindwtr focus list widget" />
                        </Screenshots>
                      </LightMode>
                    </ThemeResources>
                  </Definition>
                </Definitions>
              </WidgetProvider>
            </uap3:Properties>
          </uap3:AppExtension>
        </uap3:Extension>

"@
}
Write-Host "Widgets Board provider included: $hasWidgetsBoardProvider"
$manifest = @"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:uap3="http://schemas.microsoft.com/appx/manifest/uap/windows10/3"
         xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
         xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities">
  <Identity Name="$IdentityName" ProcessorArchitecture="x64"
            Publisher="$Publisher"
            Version="$MsixVersion" />
  <Properties>
    <DisplayName>Mindwtr</DisplayName>
    <PublisherDisplayName>$PublisherDisplayName</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.19041.0" />
$widgetsBoardDependency  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
  </Resources>
  <Applications>
    <Application Id="App" Executable="mindwtr.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Mindwtr"
                          Description="Local-first GTD application"
                          BackgroundColor="transparent"
                          Square150x150Logo="Assets\Square150x150Logo.png"
                          Square44x44Logo="Assets\Square44x44Logo.png">
      </uap:VisualElements>
      <Extensions>
        <uap3:Extension Category="windows.protocol" Executable="mindwtr.exe" EntryPoint="Windows.FullTrustApplication">
          <uap3:Protocol Name="mindwtr" Parameters="&quot;%1&quot;" />
        </uap3:Extension>
        <!-- TaskId must match STORE_STARTUP_TASK_ID in src-tauri/src/autostart.rs -->
        <uap5:Extension Category="windows.startupTask" Executable="mindwtr.exe" EntryPoint="Windows.FullTrustApplication">
          <uap5:StartupTask TaskId="MindwtrStartup" Enabled="false" DisplayName="Mindwtr" />
        </uap5:Extension>
$widgetsBoardExtensions      </Extensions>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"@
$manifest | Out-File -FilePath "msix-staging\AppxManifest.xml" -Encoding UTF8
$msixPath = $OutputPath
$makeappx = Get-ChildItem -Path "C:\Program Files (x86)\Windows Kits" -Recurse -Filter "makeappx.exe" -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match "\\x64\\makeappx.exe$" } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $makeappx) {
  throw "makeappx.exe not found for x64"
}
& $makeappx pack /d msix-staging /p $msixPath /o
if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed" }
if (Test-Path "$outDir/portable.txt") { throw 'Portable marker must not be present in a Store package' }
