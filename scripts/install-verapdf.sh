#!/usr/bin/env bash
# Optional Linux CLI installation. Requires Java on PATH.
set -euo pipefail
dest=${1:?Usage: install-verapdf.sh /absolute/path/to/new-directory}
if [[ $dest != /* || -e $dest || -L $dest ]]; then
  echo "Choose an absolute path that does not already exist." >&2
  exit 1
fi
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
version=1.30.4
if [[ -n ${VERAPDF_ARCHIVE:-} ]]; then
  cp -- "$VERAPDF_ARCHIVE" "$tmp/installer.zip"
else
  curl -fsSL --retry 3 --max-time 300 -o "$tmp/installer.zip" \
    "https://software.verapdf.org/releases/1.30/verapdf-greenfield-$version-installer.zip"
fi
cd "$tmp"
echo '04415ef3f149526a3048b9889723e81320ddf013bd891bcc7f0f297f3eadcc23  installer.zip' | sha256sum -c -
unzip -q installer.zip
cat > install.xml <<XML
<AutomatedInstallation langpack="eng">
  <com.izforge.izpack.panels.htmlhello.HTMLHelloPanel id="welcome"/>
  <com.izforge.izpack.panels.target.TargetPanel id="install_dir">
    <installpath>$tmp/vera</installpath>
  </com.izforge.izpack.panels.target.TargetPanel>
  <com.izforge.izpack.panels.packs.PacksPanel id="sdk_pack_select">
    <pack index="0" name="veraPDF GUI" selected="false"/>
    <pack index="1" name="veraPDF CLI" selected="true"/>
    <pack index="2" name="veraPDF Documentation" selected="false"/>
    <pack index="3" name="veraPDF Sample Plugins" selected="false"/>
  </com.izforge.izpack.panels.packs.PacksPanel>
  <com.izforge.izpack.panels.install.InstallPanel id="install"/>
  <com.izforge.izpack.panels.finish.FinishPanel id="finish"/>
</AutomatedInstallation>
XML
java -jar "verapdf-greenfield-$version/verapdf-izpack-installer-$version.jar" install.xml
./vera/verapdf --version
mv -T vera "$dest"
