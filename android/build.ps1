# Monta o APK do Placar sem Gradle.
# Requisitos: Android SDK (build-tools 34, platform android-34) e um JDK 17+.
# Uso: powershell -ExecutionPolicy Bypass -File android/build.ps1

param(
  [string]$Sdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { "$env:LOCALAPPDATA\Android\Sdk" }),
  [string]$JavaHome = $(if ($env:JAVA_HOME) { $env:JAVA_HOME } else { "C:\Program Files\Android\Android Studio\jbr" }),
  # EndereÃ§o pÃºblico fixo do servidor (Docker/Fly/Render ou tÃºnel nomeado).
  # Vira a primeira tentativa do app; com ele o APK abre em qualquer rede e
  # com o computador desligado. Ex.: -PublicUrl https://placar.exemplo.com
  [string]$PublicUrl = $(if ($env:PUBLIC_URL) { $env:PUBLIC_URL } else { "" })
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# Endereço automático: -PublicUrl, depois a variável de ambiente, depois o
# public-url.txt do projeto e, por fim, o servidor fixo. Sem isso o APK saía
# sem endereço e abria pedindo configuração.
if (-not $PublicUrl) {
  $urlFile = Join-Path (Split-Path -Parent $root) "public-url.txt"
  if (Test-Path $urlFile) { $PublicUrl = (Get-Content $urlFile -Raw).Trim() }
}
if (-not $PublicUrl) { $PublicUrl = "https://placar-3q06.onrender.com" }
$btRoot = Join-Path $Sdk "build-tools"
$buildTools = Get-ChildItem $btRoot -Directory -ErrorAction SilentlyContinue |
  Sort-Object { [version]($_.Name -replace "[^0-9.]", "") } -Descending |
  Select-Object -First 1 -ExpandProperty FullName
$androidJar = Join-Path $Sdk "platforms\android-34\android.jar"
$work = Join-Path $root "build"
$gen = Join-Path $work "gen"
$classes = Join-Path $work "classes"
$dex = Join-Path $work "dex"
$out = Join-Path $work "placar.apk"

foreach ($path in @($buildTools, $androidJar, (Join-Path $JavaHome "bin\javac.exe"))) {
  if (-not (Test-Path $path)) { throw "NÃ£o encontrado: $path. Instale o Android SDK (build-tools 34 + platform android-34) e um JDK." }
}

# d8 e apksigner chamam o java pelo PATH/JAVA_HOME.
$env:JAVA_HOME = $JavaHome
$env:PATH = (Join-Path $JavaHome "bin") + ";" + $env:PATH

$aapt2 = Join-Path $buildTools "aapt2.exe"
$d8 = Join-Path $buildTools "d8.bat"
$zipalign = Join-Path $buildTools "zipalign.exe"
$apksigner = Join-Path $buildTools "apksigner.bat"
$javac = Join-Path $JavaHome "bin\javac.exe"
$jar = Join-Path $JavaHome "bin\jar.exe"
$keytool = Join-Path $JavaHome "bin\keytool.exe"

if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force -Path $work, $gen, $classes, $dex | Out-Null

# EndereÃ§o pÃºblico fixo: gravado como recurso para o app usar antes de tudo.
if ($PublicUrl) {
  $PublicUrl = $PublicUrl.Trim().TrimEnd("/")
  if ($PublicUrl -notmatch "^(?i)https?://[^\s/]+$") { throw "PublicUrl invalida: $PublicUrl" }
  $escaped = [System.Security.SecurityElement]::Escape($PublicUrl)
  Write-Host "Endereco publico fixo: $PublicUrl" -ForegroundColor Green
} else {
  $escaped = ""
}
$publicXml = @"
<?xml version="1.0" encoding="utf-8"?>
<!-- Gerado por android/build.ps1: endereÃ§o pÃºblico fixo do servidor. -->
<resources>
    <string name="default_public" translatable="false">$escaped</string>
</resources>
"@
Set-Content -Path (Join-Path $root "res\values\public_url.xml") -Value $publicXml -Encoding utf8

# Ãcones em todas as densidades
$icon = Join-Path $root "..\public\icons\icon-512.png"
$densities = @("mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi")
foreach ($density in $densities) {
  $dir = Join-Path $root "res\mipmap-$density"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Copy-Item $icon (Join-Path $dir "ic_launcher.png") -Force
}

Write-Host "1/6 compilando recursosâ€¦"
& $aapt2 compile --dir (Join-Path $root "res") -o (Join-Path $work "res.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile falhou" }

Write-Host "2/6 linkando recursosâ€¦"
& $aapt2 link -o (Join-Path $work "base.apk") -I $androidJar --manifest (Join-Path $root "AndroidManifest.xml") -R (Join-Path $work "res.zip") --java $gen --min-sdk-version 23 --target-sdk-version 34 --version-code 14 --version-name 1.7.1 --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw "aapt2 link falhou" }

Write-Host "3/6 compilando Javaâ€¦"
$sources = @()
$sources += Get-ChildItem (Join-Path $root "java") -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$sources += Get-ChildItem $gen -Recurse -Filter *.java | ForEach-Object { $_.FullName }
& $javac --release 17 -classpath $androidJar -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw "javac falhou" }

Write-Host "4/6 gerando classes.dexâ€¦"
& $jar cf (Join-Path $work "classes.jar") -C $classes .
& $d8 --lib $androidJar --min-api 23 --output $dex (Join-Path $work "classes.jar")
if ($LASTEXITCODE -ne 0) { throw "d8 falhou" }

Write-Host "5/6 empacotandoâ€¦"
Copy-Item (Join-Path $work "base.apk") (Join-Path $work "unsigned.apk") -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open((Join-Path $work "unsigned.apk"), [System.IO.Compression.ZipArchiveMode]::Update)
$entry = $zip.CreateEntry("classes.dex", [System.IO.Compression.CompressionLevel]::NoCompression)
$stream = $entry.Open()
$bytes = [System.IO.File]::ReadAllBytes((Join-Path $dex "classes.dex"))
$stream.Write($bytes, 0, $bytes.Length)
$stream.Close()
$zip.Dispose()

& $zipalign -f 4 (Join-Path $work "unsigned.apk") (Join-Path $work "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "zipalign falhou" }

Write-Host "6/6 assinandoâ€¦"
$keystore = Join-Path $root "debug.keystore"
if (-not (Test-Path $keystore)) {
  & $keytool -genkeypair -keystore $keystore -alias androiddebugkey -storepass android -keypass android -dname "CN=Android Debug,O=Android,C=BR" -keyalg RSA -keysize 2048 -validity 10000
  if ($LASTEXITCODE -ne 0) { throw "keytool falhou" }
}

& $apksigner sign --ks $keystore --ks-pass pass:android --key-pass pass:android --out $out (Join-Path $work "aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "apksigner falhou" }

& $apksigner verify --print-certs $out
Write-Host ""
Write-Host "APK pronto: $out"
Write-Host "Instale com: adb install -r `"$out`" ou copie para o celular e abra o arquivo."

