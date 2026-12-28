#!/bin/zsh
# Builds dist/agent-dashboard-<version>.vsix. With --install, also installs it in VS Code, Cursor and Grok Build.
set -e
root="${0:A:h:h}"; cd "$root"
version=$(sed -nE 's/^  "version": "([^"]+)".*/\1/p' package.json); publisher=$(sed -nE 's/^  "publisher": "([^"]+)".*/\1/p' package.json)
out="$root/dist/agent-dashboard-$version.vsix"; work=$(mktemp -d)
mkdir -p "$work/extension" dist
cp -R package.json extension.js server.mjs lib public media README.md LICENSE "$work/extension/"
cat > "$work/[Content_Types].xml" <<X
<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="mjs" ContentType="application/javascript"/><Default Extension="html" ContentType="text/html"/><Default Extension="css" ContentType="text/css"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="vsixmanifest" ContentType="text/xml"/><Override PartName="/extension/LICENSE" ContentType="text/plain"/></Types>
X
cat > "$work/extension.vsixmanifest" <<X
<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="agent-dashboard" Version="$version" Publisher="$publisher"/><DisplayName>Agent Dashboard</DisplayName><Description xml:space="preserve">See every Claude Code session and Grok agent on your Mac.</Description><Icon>extension/media/icon.png</Icon><License>extension/LICENSE</License><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.102.0"/><Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/><Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/media/icon.png" Addressable="true"/></Assets></PackageManifest>
X
rm -f "$out"; (cd "$work" && zip -qrX "$out" . -x '*.DS_Store'); rm -r "$work"; echo "$out"
[[ "$1" == --install ]] || exit 0
for c in "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" "/Applications/Cursor.app/Contents/Resources/app/bin/cursor" "/Applications/Grok Build.app/Contents/Resources/app/bin/cursor"; do
  [[ -x "$c" ]] && NODE_NO_WARNINGS=1 "$c" --install-extension "$out" --force
done
